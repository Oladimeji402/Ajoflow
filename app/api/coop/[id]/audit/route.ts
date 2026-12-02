import { NextResponse } from "next/server";
import { z } from "zod";
import { serverErrorResponse } from "@/lib/api/auth";
import { requireActiveMember, isOfficer } from "@/lib/cooperatives/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const PAGE = 10;

/** The cooperative's audit trail: who did what to whom. Officers only. 10 per page. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const who = await requireActiveMember(id);
    if (who.error) return who.error;
    if (!isOfficer(who.me.role)) return NextResponse.json({ error: "Only officers can see the audit trail." }, { status: 403 });

    const page = Math.min(100000, Math.max(1, Number(new URL(request.url).searchParams.get("page") ?? 1) || 1));
    const admin = createSupabaseAdminClient(); // the audit table has no direct access for app roles
    const { data: rows, count, error } = await admin.from("coop_audit").select("id, actor_id, action, target_user, detail, created_at", { count: "exact" })
      .eq("group_id", id).order("id", { ascending: false }).range((page - 1) * PAGE, page * PAGE - 1);
    if (error) return serverErrorResponse(error);

    const ids = [...new Set((rows ?? []).flatMap((r) => [r.actor_id, r.target_user]).filter(Boolean))] as string[];
    const { data: names } = ids.length ? await admin.from("coop_members").select("user_id, display_name").eq("group_id", id).in("user_id", ids) : { data: [] as { user_id: string; display_name: string }[] };
    const nameOf = new Map((names ?? []).map((n) => [n.user_id, n.display_name]));
    return NextResponse.json({ data: { page, pageSize: PAGE, total: count ?? 0, rows: (rows ?? []).map((r) => ({ id: r.id, action: r.action, detail: r.detail, createdAt: r.created_at, actor: r.actor_id ? nameOf.get(r.actor_id) ?? "Former member" : "System", target: r.target_user ? nameOf.get(r.target_user) ?? "Former member" : null })) } });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
