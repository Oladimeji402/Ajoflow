import { NextResponse } from "next/server";
import { z } from "zod";
import { badRequestResponse, serverErrorResponse } from "@/lib/api/auth";
import { requireActiveMember, isOfficer, notify, groupName } from "@/lib/cooperatives/server";
import { computeDues } from "@/lib/cooperatives/dues";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { RATE_LIMITS, enforceRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";

type Ctx = { params: Promise<{ id: string }> };
const idOk = (id: string) => z.string().uuid().safeParse(id).success;

async function loadDues(supabase: Awaited<ReturnType<typeof requireActiveMember>> extends infer R ? R extends { supabase: infer S } ? S : never : never, id: string, onlyUser?: string) {
  const { data: group } = await supabase.from("coop_groups").select("plan_amount, plan_frequency, due_day").eq("id", id).maybeSingle();
  if (!group) return null;
  let mq = supabase.from("coop_members").select("user_id, display_name, member_no, joined_at, role").eq("group_id", id).eq("status", "active");
  if (onlyUser) mq = mq.eq("user_id", onlyUser);
  const { data: members } = await mq.order("member_no", { ascending: true }).limit(5000);
  let cq = supabase.from("coop_contributions").select("member_id, amount, created_at").eq("group_id", id).order("created_at", { ascending: false }).limit(100000);
  if (onlyUser) cq = cq.eq("member_id", onlyUser);
  const { data: pays } = await cq;
  const paid = new Map<string, { total: number; last: string | null }>();
  for (const p of pays ?? []) {
    const t = paid.get(p.member_id) ?? { total: 0, last: null };
    t.total += Number(p.amount); t.last = t.last ?? p.created_at; paid.set(p.member_id, t);
  }
  const plan = { amount: Number(group.plan_amount), frequency: group.plan_frequency as "Weekly" | "Monthly", dueDay: String(group.due_day) };
  return (members ?? []).map((m) => ({
    userId: m.user_id, name: m.display_name, memberNo: m.member_no, role: m.role, joinedAt: m.joined_at, lastPaid: paid.get(m.user_id)?.last ?? null,
    ...computeDues(plan, m.joined_at, paid.get(m.user_id)?.total ?? 0),
  }));
}

/** Officers: everyone's dues. Members: their own. */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    const { id } = await ctx.params;
    if (!idOk(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const who = await requireActiveMember(id);
    if (who.error) return who.error;
    const rows = await loadDues(who.supabase, id, isOfficer(who.me.role) ? undefined : who.user.id);
    return NextResponse.json({ data: { rows: rows ?? [], me: who.user.id } });
  } catch (error) {
    return serverErrorResponse(error);
  }
}

const reminderSchema = z.object({ userId: z.string().uuid() });

/** Send a member an in-app reminder. Admin, co-admin or financial officer. One per member per 24 hours. */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const { id } = await ctx.params;
    if (!idOk(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const who = await requireActiveMember(id);
    if (who.error) return who.error;
    if (!["admin", "co_admin", "fin_officer"].includes(who.me.role)) return NextResponse.json({ error: "You do not have permission to send reminders." }, { status: 403 });

    const limited = await enforceRateLimit(`coop-remind:${who.user.id}:${getClientIp(request)}`, RATE_LIMITS.moneySpend);
    if (!limited.ok) return rateLimitResponse(limited.retryAfterSeconds);
    const parsed = reminderSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequestResponse("Invalid request.");

    const rows = await loadDues(who.supabase, id, parsed.data.userId);
    const row = rows?.[0];
    if (!row) return NextResponse.json({ error: "That person is not an active member." }, { status: 404 });
    if (row.outstanding <= 0) return NextResponse.json({ error: "This member is up to date." }, { status: 409 });

    const admin = createSupabaseAdminClient();
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { count } = await admin.from("notifications").select("id", { count: "exact", head: true })
      .eq("user_id", row.userId).eq("type", "coop_dues_reminder").eq("metadata->>groupId", id).gte("created_at", since);
    if ((count ?? 0) > 0) return NextResponse.json({ error: "A reminder was already sent in the last 24 hours." }, { status: 429 });

    const name = await groupName(id);
    await notify([row.userId], {
      type: "coop_dues_reminder", groupId: id, href: `/cooperatives/${id}/pay`, email: true,
      title: "Contribution reminder",
      body: `${name}: you have ₦${row.outstanding.toLocaleString("en-NG")} outstanding (${row.periodsBehind} period${row.periodsBehind === 1 ? "" : "s"}).`,
    });
    return NextResponse.json({ data: { ok: true } });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
