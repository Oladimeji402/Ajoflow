import { NextResponse } from "next/server";
import { z } from "zod";
import { badRequestResponse, requireUser, serverErrorResponse } from "@/lib/api/auth";
import { cooperativesEnabled } from "@/lib/cooperatives/flag";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { RATE_LIMITS, enforceRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";
import { notify, memberIdsWithRole, groupName } from "@/lib/cooperatives/server";

// 8 characters, upper-case letters and digits. Rejecting anything else early keeps junk away from the database.
const codeSchema = z.string().trim().transform((s) => s.toUpperCase()).pipe(z.string().regex(/^[A-Z0-9]{8}$/, "Enter the 8-character code from your cooperative."));

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("lookup"), code: codeSchema }),
  z.object({ action: z.literal("request"), code: codeSchema, displayName: z.string().trim().min(2, "Enter your name.").max(80) }),
]);

const MESSAGES: Record<string, [number, string]> = {
  // One message for wrong, expired and not-yet-verified codes, so a code cannot be probed.
  invalid_code: [404, "That code is not valid or has expired. Ask your cooperative for a new one."],
  already_member: [409, "You are already a member of this cooperative."],
  not_allowed: [403, "You cannot join this cooperative. Contact its officers."],
  too_many_pending: [429, "You already have 5 requests waiting. Wait for a reply before sending more."],
  user_not_active: [403, "Your account cannot join cooperatives right now."],
  invalid_name: [400, "Enter your name as the cooperative knows you."],
};

/**
 * Join a cooperative with an invite code.
 *  lookup  -> a small preview (name, state, plan, size, who leads it). No bank or member details.
 *  request -> creates a PENDING membership. It grants no access until an officer approves.
 */
export async function POST(request: Request) {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const auth = await requireUser();
    if (auth.error || !auth.user) return auth.error!;

    // Both per account and per network address: guessing codes must be slow.
    const [byUser, byIp] = await Promise.all([
      enforceRateLimit(`coop-join:u:${auth.user.id}`, RATE_LIMITS.moneySpend),
      enforceRateLimit(`coop-join:ip:${getClientIp(request)}`, { limit: 30, windowSeconds: 60 }),
    ]);
    if (!byUser.ok) return rateLimitResponse(byUser.retryAfterSeconds);
    if (!byIp.ok) return rateLimitResponse(byIp.retryAfterSeconds);

    const raw = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequestResponse(parsed.error.issues[0]?.message ?? "Invalid request.");

    const admin = createSupabaseAdminClient();

    if (parsed.data.action === "lookup") {
      const { data, error } = await admin.rpc("coop_lookup_invite", { p_code: parsed.data.code });
      if (error) return serverErrorResponse(error);
      const r = data as Record<string, unknown> | null;
      if (!r?.ok) return NextResponse.json({ error: MESSAGES.invalid_code[1] }, { status: 404 });
      return NextResponse.json({
        data: {
          name: r.name, state: r.state, planName: r.plan_name, planAmount: Number(r.plan_amount),
          planFrequency: r.plan_frequency, dueDay: r.due_day, memberCount: r.member_count, ledBy: r.led_by,
        },
      });
    }

    const { data, error } = await admin.rpc("coop_request_join", {
      p_user_id: auth.user.id,
      p_code: parsed.data.code,
      p_display_name: parsed.data.displayName,
    });
    if (error) return serverErrorResponse(error);
    const r = data as { ok?: boolean; code?: string; group_id?: string } | null;
    if (!r?.ok) {
      const [status, message] = MESSAGES[r?.code ?? ""] ?? [400, "We could not send your request."];
      return NextResponse.json({ error: message, code: r?.code, groupId: r?.code === "already_member" ? r.group_id : undefined }, { status });
    }
    if (r.code !== "already_requested" && r.group_id) {
      const [officers, name] = await Promise.all([memberIdsWithRole(r.group_id, ["admin", "co_admin"]), groupName(r.group_id)]);
      const { count } = await admin.from("coop_audit").select("id", { count: "exact", head: true })
        .eq("group_id", r.group_id).eq("actor_id", auth.user.id).eq("action", "join_requested")
        .gte("created_at", new Date(Date.now() - 24 * 3600 * 1000).toISOString());
      await notify(officers, { email: (count ?? 0) <= 1, type: "coop_group_join_request", groupId: r.group_id, href: `/cooperatives/${r.group_id}/members`, title: "New join request", body: `${parsed.data.displayName} asked to join ${name}.` });
    }
    return NextResponse.json({ data: { status: r.code === "already_requested" ? "already_requested" : "requested" } }, { status: 201 });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
