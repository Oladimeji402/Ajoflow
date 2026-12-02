import { NextResponse } from "next/server";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { requireUser, serverErrorResponse } from "@/lib/api/auth";
import { cooperativesEnabled } from "@/lib/cooperatives/flag";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { RATE_LIMITS, enforceRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";

// No I, O, 0 or 1, so a code read aloud or from a WhatsApp message is not misread. Matches the database check.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

type Ctx = { params: Promise<{ id: string }> };

async function officerOnly(id: string) {
  const auth = await requireUser();
  if (auth.error || !auth.user) return { error: auth.error! };
  const { data: me } = await auth.supabase
    .from("coop_members").select("role, status").eq("group_id", id).eq("user_id", auth.user.id).maybeSingle();
  if (!me || me.status !== "active") return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  if (me.role !== "admin" && me.role !== "co_admin") return { error: NextResponse.json({ error: "Only the admin or co-admin can manage invites." }, { status: 403 }) };
  return { user: auth.user };
}

async function currentOrNew(userId: string, id: string, force: boolean) {
  const admin = createSupabaseAdminClient();
  const { data: g } = await admin.from("coop_groups").select("invite_code, invite_expires_at, status").eq("id", id).maybeSingle();
  if (!g || g.status !== "active") return { error: "This cooperative is not active.", status: 409 as const };
  const live = g.invite_code && g.invite_expires_at && new Date(g.invite_expires_at).getTime() > Date.now();
  if (live && !force) return { code: g.invite_code as string, expiresAt: g.invite_expires_at as string };

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode();
    const { data, error } = await admin.rpc("coop_set_invite_code", { p_actor: userId, p_group_id: id, p_code: code });
    if (error) throw error;
    const r = data as { ok?: boolean; code?: string } | null;
    if (r?.ok) {
      const { data: fresh } = await admin.from("coop_groups").select("invite_expires_at").eq("id", id).maybeSingle();
      return { code, expiresAt: fresh?.invite_expires_at as string };
    }
    if (r?.code !== "code_taken") return { error: "Could not create an invite code.", status: 400 as const };
  }
  return { error: "Could not create an invite code. Try again.", status: 503 as const };
}

async function handle(request: Request, ctx: Ctx, force: boolean) {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const who = await officerOnly(id);
    if (who.error) return who.error;
    const limited = await enforceRateLimit(`coop-invite:${who.user!.id}:${getClientIp(request)}`, RATE_LIMITS.moneySpend);
    if (!limited.ok) return rateLimitResponse(limited.retryAfterSeconds);

    const r = await currentOrNew(who.user!.id, id, force);
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });
    return NextResponse.json({ data: { code: r.code, expiresAt: r.expiresAt } });
  } catch (error) {
    return serverErrorResponse(error);
  }
}

/** Current invite code (created on first use). Admin or co-admin only. */
export const GET = (request: Request, ctx: Ctx) => handle(request, ctx, false);
/** Make a new code. The old one stops working immediately. */
export const POST = (request: Request, ctx: Ctx) => handle(request, ctx, true);
