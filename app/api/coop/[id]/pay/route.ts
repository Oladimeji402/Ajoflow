import { NextResponse } from "next/server";
import { z } from "zod";
import { badRequestResponse, requireUser, serverErrorResponse } from "@/lib/api/auth";
import { cooperativesEnabled } from "@/lib/cooperatives/flag";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { RATE_LIMITS, enforceRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";
import { notify, groupName } from "@/lib/cooperatives/server";

const idSchema = z.string().uuid();
const bodySchema = z.object({
  amount: z.number().min(50, "The minimum payment is ₦50.").max(10_000_000),
  periodLabel: z.string().trim().min(2).max(60),
  // One UUID per user intent, generated on the client. A retry reuses it, so it cannot double-charge.
  idempotencyKey: z.string().uuid(),
});

type Ctx = { params: Promise<{ id: string }> };

/** What the Pay screen needs: wallet balance, plan and the member's standing. */
export async function GET(_req: Request, ctx: Ctx) {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const { id } = await ctx.params;
    if (!idSchema.safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const auth = await requireUser();
    if (auth.error || !auth.user) return auth.error!;

    const [{ data: group }, { data: member }, { data: profile }, { data: mine }] = await Promise.all([
      auth.supabase.from("coop_groups")
        .select("id, name, status, plan_name, plan_amount, plan_frequency, due_day").eq("id", id).maybeSingle(),
      auth.supabase.from("coop_members")
        .select("role, status").eq("group_id", id).eq("user_id", auth.user.id).maybeSingle(),
      auth.supabase.from("profiles").select("wallet_balance").eq("id", auth.user.id).maybeSingle(),
      auth.supabase.from("coop_contributions")
        .select("id, amount, period_label, reference, created_at")
        .eq("group_id", id).eq("member_id", auth.user.id)
        .order("created_at", { ascending: false }).limit(200),
    ]);

    if (!group || !member) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const contributions = mine ?? [];
    return NextResponse.json({
      data: {
        group,
        memberStatus: member.status,
        role: member.role,
        walletBalance: Number(profile?.wallet_balance ?? 0),
        myTotal: contributions.reduce((sum, c) => sum + Number(c.amount), 0),
        recent: contributions.slice(0, 10),
      },
    });
  } catch (error) {
    return serverErrorResponse(error);
  }
}

/** Pay a contribution from the member's wallet. The database function does the debit atomically. */
export async function POST(request: Request, ctx: Ctx) {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const { id } = await ctx.params;
    if (!idSchema.safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const auth = await requireUser();
    if (auth.error || !auth.user) return auth.error!;

    const limited = await enforceRateLimit(
      `money-spend:coop:${auth.user.id}:${getClientIp(request)}`,
      RATE_LIMITS.moneySpend,
    );
    if (!limited.ok) return rateLimitResponse(limited.retryAfterSeconds);

    let body: unknown;
    try { body = await request.json(); } catch { return badRequestResponse("Invalid JSON."); }
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) return badRequestResponse(parsed.error.issues[0]?.message ?? "Validation failed.");
    const { amount, periodLabel, idempotencyKey } = parsed.data;

    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.rpc("coop_pay_from_wallet", {
      p_user_id: auth.user.id,
      p_group_id: id,
      p_amount: amount,
      p_period_label: periodLabel,
      p_idempotency_key: idempotencyKey,
    });
    if (error) return serverErrorResponse(error);

    const result = data as { ok?: boolean; code?: string; reference?: string; balance_after?: number } | null;
    if (!result?.ok) {
      const messages: Record<string, [number, string]> = {
        insufficient_balance: [400, "Your wallet balance is too low. Fund your wallet and try again."],
        not_a_member: [403, "You are not an active member of this cooperative."],
        group_not_active: [409, "This cooperative has not been verified yet."],
        user_not_active: [403, "Your account cannot make payments right now."],
        idempotency_conflict: [409, "This payment request was already used with different details."],
        invalid_amount: [400, "Enter a valid amount."],
      };
      const [status, message] = messages[result?.code ?? ""] ?? [400, `Unable to complete payment (${result?.code ?? "unknown"}).`];
      return NextResponse.json({ error: message, code: result?.code }, { status });
    }

    if (result.code !== "replayed") {
      await notify([auth.user.id], {
        type: "coop_group_payment", groupId: id, href: `/cooperatives/${id}`, email: true,
        title: "Payment received", body: `${await groupName(id)}: ₦${amount.toLocaleString("en-NG")} recorded. Reference ${result.reference}.`,
      });
    }
    return NextResponse.json({
      data: {
        reference: result.reference,
        replayed: result.code === "replayed",
        balanceAfter: result.balance_after ?? null,
        status: "confirmed",
      },
    });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
