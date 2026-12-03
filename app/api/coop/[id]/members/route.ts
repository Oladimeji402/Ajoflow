import { NextResponse } from "next/server";
import { z } from "zod";
import { badRequestResponse, requireUser, serverErrorResponse } from "@/lib/api/auth";
import { cooperativesEnabled } from "@/lib/cooperatives/flag";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { RATE_LIMITS, enforceRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";
import { notify, groupName, memberIdsWithRole } from "@/lib/cooperatives/server";

const ROLE_LABEL: Record<string, string> = { member: "Member", co_admin: "Co-admin", fin_officer: "Financial officer", auditor: "Auditor" };

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), userId: z.string().uuid() }),
  z.object({ action: z.literal("decline"), userId: z.string().uuid() }),
  z.object({ action: z.literal("set_role"), userId: z.string().uuid(), role: z.enum(["member", "co_admin", "fin_officer", "auditor"]) }),
  z.object({ action: z.enum(["suspend", "reinstate", "remove"]), userId: z.string().uuid() }),
  z.object({ action: z.literal("transfer_admin"), userId: z.string().uuid() }),
  z.object({ action: z.enum(["approve_role_change", "decline_role_change"]), requestId: z.string().uuid() }),
]);

const MESSAGES: Record<string, [number, string]> = {
  forbidden: [403, "You do not have permission to do that."],
  not_pending: [409, "This request was already handled. Refresh the page."],
  cannot_decide_own: [403, "You cannot decide your own request, or one about yourself."],
  group_not_active: [409, "This cooperative is not active."],
  cannot_change_own_role: [403, "You cannot change your own role."],
  cannot_change_admin: [403, "The admin's role cannot be changed here."],
  not_an_active_member: [409, "Only active members can be given a role."],
  invalid_role: [400, "That role is not available."],
  cannot_change_self: [403, "You cannot do that to yourself."],
  invalid_state: [409, "That member is not in a state where this can be done. Refresh the page."],
  not_a_member: [404, "That person is not a member."],
  already_pending: [409, "A role change for this person is already waiting for approval."],
  out_of_date: [409, "That person's role changed since the request was made, so it was cancelled."],
  not_found: [404, "Request not found."],
};

/** Officer actions on members. The database function re-checks the caller's role. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const auth = await requireUser();
    if (auth.error || !auth.user) return auth.error!;
    const limited = await enforceRateLimit(`coop-members:${auth.user.id}:${getClientIp(request)}`, RATE_LIMITS.moneySpend);
    if (!limited.ok) return rateLimitResponse(limited.retryAfterSeconds);

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequestResponse("Invalid request.");
    const input = parsed.data;

    const admin = createSupabaseAdminClient();
    const { data, error } =
      input.action === "set_role"
        ? await admin.rpc("coop_set_role", { p_actor: auth.user.id, p_group_id: id, p_user_id: input.userId, p_role: input.role })
        : "requestId" in input
          ? await admin.rpc("coop_decide_role_change", { p_actor: auth.user.id, p_request: input.requestId, p_decision: input.action === "approve_role_change" ? "approve" : "decline" })
          : input.action === "approve" || input.action === "decline"
            ? await admin.rpc("coop_decide_join", { p_actor: auth.user.id, p_group_id: id, p_user_id: input.userId, p_decision: input.action })
            : input.action === "transfer_admin"
              ? await admin.rpc("coop_transfer_admin", { p_actor: auth.user.id, p_group_id: id, p_new_admin: input.userId })
              : await admin.rpc("coop_set_member_status", { p_actor: auth.user.id, p_group_id: id, p_user_id: input.userId, p_action: input.action });
    if (error) return serverErrorResponse(error);

    const r = data as { ok?: boolean; code?: string; group_id?: string; user_id?: string; to_role?: string } | null;
    if (!r?.ok) {
      const [status, message] = MESSAGES[r?.code ?? ""] ?? [400, "That did not work."];
      return NextResponse.json({ error: message, code: r?.code }, { status });
    }

    const name = await groupName(id);
    const href = `/cooperatives/${id}`;

    // Role change waiting for a second officer: tell the others who can decide it.
    if (input.action === "set_role" && r.code === "pending_approval") {
      const approvers = (await memberIdsWithRole(id, ["admin", "co_admin"])).filter((u) => u !== auth.user.id && u !== input.userId);
      await notify(approvers, { type: "coop_group_role_request", groupId: id, href: `${href}/members`, title: "A role change needs your approval", body: `${name}: a change to ${ROLE_LABEL[input.role] ?? input.role} is waiting for a second officer.`, email: true });
      return NextResponse.json({ data: { ok: true, pending: true } });
    }

    if ("requestId" in input) {
      if (r.user_id && input.action === "approve_role_change") {
        await notify([r.user_id], { type: "coop_group_membership", groupId: id, href, title: "Your role changed", body: `${name}: you are now ${ROLE_LABEL[r.to_role ?? ""] ?? r.to_role}.` });
      }
      return NextResponse.json({ data: { ok: true } });
    }

    const targetId = input.userId;
    const msg: Record<string, [string, string]> = {
      approve: ["You are in", `Your request to join ${name} was approved.`],
      decline: ["Request not approved", `Your request to join ${name} was not approved.`],
      suspend: ["Membership suspended", `Your membership of ${name} was suspended. Contact an officer.`],
      reinstate: ["Membership restored", `Your membership of ${name} is active again.`],
      remove: ["Removed from cooperative", `You were removed from ${name}.`],
      transfer_admin: ["You are now the admin", `You were made admin of ${name}.`],
      set_role: ["Your role changed", input.action === "set_role" ? `${name}: you are now ${ROLE_LABEL[input.role] ?? input.role}.` : ""],
    };
    const [title, body] = msg[input.action];
    const email = ["approve", "decline", "suspend", "remove", "transfer_admin"].includes(input.action);
    await notify([targetId], { type: "coop_group_membership", groupId: id, href, title, body, email });
    return NextResponse.json({ data: { ok: true } });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
