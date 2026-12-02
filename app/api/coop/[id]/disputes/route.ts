import { NextResponse } from "next/server";
import { z } from "zod";
import { badRequestResponse, serverErrorResponse } from "@/lib/api/auth";
import { requireActiveMember, notify, memberIdsWithRole, groupName } from "@/lib/cooperatives/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { RATE_LIMITS, enforceRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";

type Ctx = { params: Promise<{ id: string }> };
const idOk = (id: string) => z.string().uuid().safeParse(id).success;

/** Disputes the caller may see (row-level security: your own, or all if you are an officer), with their threads. */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    const { id } = await ctx.params;
    if (!idOk(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const who = await requireActiveMember(id);
    if (who.error) return who.error;

    const { data: disputes, error } = await who.supabase.from("coop_disputes")
      .select("id, member_id, contribution_id, reason, status, created_at, updated_at").eq("group_id", id).order("updated_at", { ascending: false }).limit(50);
    if (error) return serverErrorResponse(error);
    const ids = (disputes ?? []).map((d) => d.id);
    const [{ data: messages }, { data: members }, { data: pays }] = await Promise.all([
      ids.length ? who.supabase.from("coop_dispute_messages").select("id, dispute_id, author_id, author_role, body, created_at").in("dispute_id", ids).order("created_at", { ascending: true }) : Promise.resolve({ data: [] }),
      who.supabase.from("coop_members").select("user_id, display_name").eq("group_id", id),
      (disputes ?? []).some((d) => d.contribution_id) ? who.supabase.from("coop_contributions").select("id, period_label, reference, amount").in("id", (disputes ?? []).map((d) => d.contribution_id).filter(Boolean) as string[]) : Promise.resolve({ data: [] }),
    ]);
    const nameOf = new Map((members ?? []).map((m) => [m.user_id, m.display_name]));
    const payOf = new Map((pays ?? []).map((p) => [p.id, p]));
    return NextResponse.json({
      data: {
        me: who.user.id,
        rows: (disputes ?? []).map((d) => ({
          id: d.id, reason: d.reason, status: d.status, createdAt: d.created_at, updatedAt: d.updated_at,
          memberId: d.member_id, memberName: nameOf.get(d.member_id) ?? "Member",
          payment: d.contribution_id ? payOf.get(d.contribution_id) ?? null : null,
          messages: (messages ?? []).filter((m) => m.dispute_id === d.id).map((m) => ({ id: m.id, role: m.author_role, authorId: m.author_id, author: nameOf.get(m.author_id) ?? "Former member", body: m.body, createdAt: m.created_at })),
        })),
      },
    });
  } catch (error) {
    return serverErrorResponse(error);
  }
}

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), reason: z.enum(["not_recorded", "wrong_amount", "duplicate", "not_mine", "other"]), contributionId: z.string().uuid().nullable().optional(), message: z.string().trim().min(3).max(1000) }),
  z.object({ action: z.literal("reply"), disputeId: z.string().uuid(), message: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal("resolve"), disputeId: z.string().uuid() }),
]);
const ERRORS: Record<string, [number, string]> = {
  not_a_member: [403, "You are not an active member."], contribution_not_found: [404, "That payment is not yours."],
  too_many_open: [429, "You already have 5 open queries. Wait for a reply first."], invalid_message: [400, "Write a message of 3 to 1000 characters."],
  forbidden: [403, "You cannot do that on this query."], already_resolved: [409, "This query is already resolved."], not_found: [404, "Query not found."], invalid_reason: [400, "Choose a reason."],
};

export async function POST(request: Request, ctx: Ctx) {
  try {
    const { id } = await ctx.params;
    if (!idOk(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const who = await requireActiveMember(id);
    if (who.error) return who.error;
    const limited = await enforceRateLimit(`coop-dispute:${who.user.id}:${getClientIp(request)}`, RATE_LIMITS.moneySpend);
    if (!limited.ok) return rateLimitResponse(limited.retryAfterSeconds);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequestResponse("Invalid request.");
    const input = parsed.data;
    const admin = createSupabaseAdminClient();

    const { data, error } = input.action === "open"
      ? await admin.rpc("coop_open_dispute", { p_user_id: who.user.id, p_group_id: id, p_contribution: input.contributionId ?? null, p_reason: input.reason, p_body: input.message })
      : input.action === "reply"
        ? await admin.rpc("coop_reply_dispute", { p_user_id: who.user.id, p_dispute: input.disputeId, p_body: input.message })
        : await admin.rpc("coop_resolve_dispute", { p_user_id: who.user.id, p_dispute: input.disputeId });
    if (error) return serverErrorResponse(error);

    const r = data as { ok?: boolean; code?: string; member_id?: string; group_id?: string } | null;
    if (!r?.ok) { const [status, message] = ERRORS[r?.code ?? ""] ?? [400, "That did not work."]; return NextResponse.json({ error: message, code: r?.code }, { status }); }

    const name = await groupName(id);
    if (input.action === "open") {
      await notify(await memberIdsWithRole(id, ["admin", "co_admin", "fin_officer"]), { type: "coop_group_dispute", groupId: id, href: `/cooperatives/${id}/disputes`, title: "A member raised a query", body: `${who.me.display_name} questioned a payment in ${name}.` });
    } else if (r.member_id && r.member_id !== who.user.id) {
      await notify([r.member_id], { type: "coop_group_dispute", groupId: id, href: `/cooperatives/${id}/disputes`, title: input.action === "reply" ? "Your query has a reply" : "Your query was resolved", body: `${name}: an officer ${input.action === "reply" ? "replied to" : "resolved"} your query.` });
    } else if (r.member_id === who.user.id && input.action === "reply") {
      await notify(await memberIdsWithRole(id, ["admin", "co_admin", "fin_officer"]), { type: "coop_group_dispute", groupId: id, href: `/cooperatives/${id}/disputes`, title: "A member replied", body: `${who.me.display_name} replied to their query in ${name}.` });
    }
    return NextResponse.json({ data: { ok: true } }, { status: input.action === "open" ? 201 : 200 });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
