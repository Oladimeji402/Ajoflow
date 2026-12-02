import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api/auth";
import { cooperativesEnabled } from "@/lib/cooperatives/flag";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { emailUsers } from "@/lib/cooperatives/email";

export type CoopRoleName = "member" | "admin" | "co_admin" | "fin_officer" | "auditor";
export const OFFICER_ROLES: CoopRoleName[] = ["admin", "co_admin", "fin_officer", "auditor"];
export const isOfficer = (r: string) => OFFICER_ROLES.includes(r as CoopRoleName);

/** Signed-in AND an active member of this cooperative. Anyone else gets a 404 so cooperatives cannot be probed. */
export async function requireActiveMember(groupId: string) {
  // Every route that uses this guard is off while the feature is switched off.
  if (!cooperativesEnabled()) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  const auth = await requireUser();
  if (auth.error || !auth.user) return { error: auth.error! };
  const { data: me } = await auth.supabase
    .from("coop_members").select("role, status, joined_at, display_name").eq("group_id", groupId).eq("user_id", auth.user.id).maybeSingle();
  if (!me || me.status !== "active") return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  return { supabase: auth.supabase, user: auth.user, me: me as { role: CoopRoleName; status: string; joined_at: string | null; display_name: string } };
}

type Note = { type: string; title: string; body: string; href?: string; groupId?: string; email?: boolean };

/** In-app notification, plus email when `email` is set. Never throws: a failure must not undo the action that caused it. */
export async function notify(userIds: string[], n: Note) {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (ids.length === 0) return;
  if (n.email) await emailUsers(ids, { title: n.title, body: n.body, href: n.href });
  try {
    const { error } = await createSupabaseAdminClient().from("notifications").insert(
      ids.map((user_id) => ({ user_id, type: n.type, title: n.title, body: n.body, metadata: { href: n.href ?? null, groupId: n.groupId ?? null } })),
    );
    if (error) console.error("[coop notify]", error.message);
  } catch (e) {
    console.error("[coop notify]", e);
  }
}

/** User ids of active members holding any of the given roles. */
export async function memberIdsWithRole(groupId: string, roles: CoopRoleName[]): Promise<string[]> {
  const { data } = await createSupabaseAdminClient().from("coop_members").select("user_id").eq("group_id", groupId).eq("status", "active").in("role", roles);
  return (data ?? []).map((m) => m.user_id);
}

export async function groupName(groupId: string): Promise<string> {
  const { data } = await createSupabaseAdminClient().from("coop_groups").select("name").eq("id", groupId).maybeSingle();
  return data?.name ?? "your cooperative";
}

/** Spreadsheet-safe CSV cell: quotes, and a leading apostrophe so =, +, -, @ cannot run as a formula when opened in Excel. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function csvResponse(filename: string, rows: unknown[][]) {
  const body = rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
  return new NextResponse(`﻿${body}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "no-store",
    },
  });
}
