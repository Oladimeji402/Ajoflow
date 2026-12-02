import { NextResponse } from "next/server";
import { z } from "zod";
import { serverErrorResponse } from "@/lib/api/auth";
import { requireActiveMember, isOfficer, csvResponse } from "@/lib/cooperatives/server";
import { computeDues } from "@/lib/cooperatives/dues";

/** Officer report: every active member with payments, what they owe and when they last paid. ?format=csv to download. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const who = await requireActiveMember(id);
    if (who.error) return who.error;
    if (!isOfficer(who.me.role)) return NextResponse.json({ error: "Only officers can see the cooperative report." }, { status: 403 });

    const [{ data: group }, { data: members }, { data: pays }] = await Promise.all([
      who.supabase.from("coop_groups").select("name, registration_no, plan_amount, plan_frequency, due_day").eq("id", id).maybeSingle(),
      who.supabase.from("coop_members").select("user_id, display_name, member_no, role, joined_at").eq("group_id", id).eq("status", "active").order("member_no", { ascending: true }).limit(5000),
      who.supabase.from("coop_contributions").select("member_id, amount, created_at").eq("group_id", id).order("created_at", { ascending: false }).limit(100000),
    ]);
    if (!group) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const paid = new Map<string, { total: number; count: number; last: string | null }>();
    const byMonth = new Map<string, number>();
    for (const p of pays ?? []) {
      const t = paid.get(p.member_id) ?? { total: 0, count: 0, last: null };
      t.total += Number(p.amount); t.count++; t.last = t.last ?? p.created_at; paid.set(p.member_id, t);
      const month = String(p.created_at).slice(0, 7);
      byMonth.set(month, (byMonth.get(month) ?? 0) + Number(p.amount));
    }
    const plan = { amount: Number(group.plan_amount), frequency: group.plan_frequency as "Weekly" | "Monthly", dueDay: String(group.due_day) };
    const rows = (members ?? []).map((m) => {
      const p = paid.get(m.user_id);
      return { userId: m.user_id, name: m.display_name, memberNo: m.member_no, role: m.role, joinedAt: m.joined_at, payments: p?.count ?? 0, lastPaid: p?.last ?? null, ...computeDues(plan, m.joined_at, p?.total ?? 0) };
    });
    const totals = { members: rows.length, paid: rows.reduce((s, r) => s + r.paid, 0), expected: rows.reduce((s, r) => s + r.expected, 0), outstanding: rows.reduce((s, r) => s + r.outstanding, 0), behind: rows.filter((r) => r.outstanding > 0).length };

    if (new URL(request.url).searchParams.get("format") === "csv") {
      return csvResponse(`${group.registration_no}-report.csv`.replace(/\//g, "-"), [
        ["Cooperative", group.name], ["Registration no.", group.registration_no], ["Generated", new Date().toISOString()], [],
        ["Member no.", "Name", "Role", "Joined", "Payments", "Paid (NGN)", "Expected (NGN)", "Outstanding (NGN)", "Last payment"],
        ...rows.map((r) => [r.memberNo ?? "", r.name, r.role, r.joinedAt ?? "", r.payments, r.paid, r.expected, r.outstanding, r.lastPaid ?? ""]),
        [], ["Totals", "", "", "", "", totals.paid, totals.expected, totals.outstanding, ""],
      ]);
    }
    return NextResponse.json({
      data: { rows, totals, months: [...byMonth.entries()].sort().reverse().slice(0, 12).map(([month, amount]) => ({ month, amount })), generatedAt: new Date().toISOString() },
    });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
