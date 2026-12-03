import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, serverErrorResponse } from "@/lib/api/auth";
import { cooperativesEnabled } from "@/lib/cooperatives/flag";

const OFFICER_ROLES = new Set(["admin", "co_admin", "fin_officer", "auditor"]);

/**
 * Officer view of a cooperative: members, totals and recent payments.
 * Row-level security already limits these tables to officers of this cooperative,
 * and we check the role here as well so a plain member gets a clear 403.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const auth = await requireUser();
    if (auth.error || !auth.user) return auth.error!;

    const { data: me } = await auth.supabase
      .from("coop_members").select("role, status").eq("group_id", id).eq("user_id", auth.user.id).maybeSingle();
    if (!me || me.status !== "active") return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!OFFICER_ROLES.has(me.role)) return NextResponse.json({ error: "Only officers can see this." }, { status: 403 });

    const [{ data: members, error: mErr }, { data: contributions, error: cErr }, { data: roleReqs }] = await Promise.all([
      auth.supabase.from("coop_members")
        .select("user_id, display_name, member_no, role, status").eq("group_id", id).order("member_no", { ascending: true }),
      auth.supabase.from("coop_contributions")
        .select("id, member_id, amount, period_label, reference, created_at")
        .eq("group_id", id).order("created_at", { ascending: false }).limit(5000),
      auth.supabase.from("coop_role_change_requests").select("id, user_id, from_role, to_role, requested_by, created_at").eq("group_id", id).eq("status", "pending"),
    ]);
    if (mErr || cErr) return serverErrorResponse(mErr ?? cErr);

    const totals = new Map<string, { total: number; last: string | null }>();
    let recordedTotal = 0;
    for (const c of contributions ?? []) {
      const amount = Number(c.amount);
      recordedTotal += amount;
      const t = totals.get(c.member_id) ?? { total: 0, last: null };
      t.total += amount;
      t.last = t.last ?? c.created_at; // rows are newest first
      totals.set(c.member_id, t);
    }
    const nameById = new Map((members ?? []).map((m) => [m.user_id, m.display_name]));

    return NextResponse.json({
      data: {
        me: auth.user.id,
        roleRequests: (roleReqs ?? []).map((q) => ({ id: q.id, userId: q.user_id, userName: nameById.get(q.user_id) ?? "Member", fromRole: q.from_role, toRole: q.to_role, requestedBy: q.requested_by, requestedByName: nameById.get(q.requested_by) ?? "Officer", createdAt: q.created_at })),
        memberCount: (members ?? []).filter((m) => m.status === "active").length,
        pendingCount: (members ?? []).filter((m) => m.status === "pending").length,
        recordedTotal,
        members: (members ?? []).map((m) => ({
          ...m,
          total: totals.get(m.user_id)?.total ?? 0,
          last_paid: totals.get(m.user_id)?.last ?? null,
        })),
        recent: (contributions ?? []).slice(0, 15).map((c) => ({
          id: c.id, amount: c.amount, period_label: c.period_label, reference: c.reference,
          created_at: c.created_at, member_name: nameById.get(c.member_id) ?? "Member",
        })),
      },
    });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
