import { NextResponse } from "next/server";
import { z } from "zod";
import { serverErrorResponse } from "@/lib/api/auth";
import { requireActiveMember, isOfficer, csvResponse } from "@/lib/cooperatives/server";
import { computeDues } from "@/lib/cooperatives/dues";

/**
 * A member's statement: every payment, totals, and what is still owed.
 *   ?member=me (default) or ?member=<user id> (officers only)    ?format=json (default) | csv
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const who = await requireActiveMember(id);
    if (who.error) return who.error;

    const sp = new URL(request.url).searchParams;
    const memberParam = sp.get("member") ?? "me";
    const target = memberParam === "me" ? who.user.id : memberParam;
    if (!z.string().uuid().safeParse(target).success) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (target !== who.user.id && !isOfficer(who.me.role)) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const [{ data: group }, { data: member }, { data: pays }] = await Promise.all([
      who.supabase.from("coop_groups").select("name, registration_no, plan_name, plan_amount, plan_frequency, due_day").eq("id", id).maybeSingle(),
      who.supabase.from("coop_members").select("display_name, member_no, joined_at, role, status").eq("group_id", id).eq("user_id", target).maybeSingle(),
      who.supabase.from("coop_contributions").select("created_at, period_label, reference, amount").eq("group_id", id).eq("member_id", target).order("created_at", { ascending: true }).limit(20000),
    ]);
    if (!group || !member) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const rows = (pays ?? []).map((p) => ({ date: p.created_at, period: p.period_label, reference: p.reference, amount: Number(p.amount) }));
    const total = rows.reduce((s, r) => s + r.amount, 0);
    const dues = computeDues({ amount: Number(group.plan_amount), frequency: group.plan_frequency as "Weekly" | "Monthly", dueDay: String(group.due_day) }, member.joined_at, total);

    if (sp.get("format") === "csv") {
      return csvResponse(`statement-${(member.member_no ?? "member")}.csv`, [
        ["Cooperative", group.name], ["Registration no.", group.registration_no], ["Member", member.display_name], ["Member no.", member.member_no ?? ""],
        ["Generated", new Date().toISOString()], [],
        ["Date", "Period", "Reference", "Amount (NGN)"],
        ...rows.map((r) => [r.date, r.period, r.reference, r.amount]),
        [], ["Total paid", "", "", total], ["Outstanding", "", "", dues.outstanding],
      ]);
    }
    return NextResponse.json({ data: { cooperative: group.name, registrationNo: group.registration_no, member: { name: member.display_name, memberNo: member.member_no, joinedAt: member.joined_at }, rows, total, dues, generatedAt: new Date().toISOString() } });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
