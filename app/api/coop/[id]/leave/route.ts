import { NextResponse } from "next/server";
import { z } from "zod";
import { serverErrorResponse } from "@/lib/api/auth";
import { requireActiveMember, notify, memberIdsWithRole, groupName } from "@/lib/cooperatives/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/** Leave a cooperative. The admin must hand over the role first. Past payments stay on the record. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const who = await requireActiveMember(id);
    if (who.error) return who.error;

    const { data, error } = await createSupabaseAdminClient().rpc("coop_leave", { p_user_id: who.user.id, p_group_id: id });
    if (error) return serverErrorResponse(error);
    const r = data as { ok?: boolean; code?: string } | null;
    if (!r?.ok) {
      const msg = r?.code === "admin_must_transfer" ? "Hand the admin role to another member before you leave." : "You cannot leave right now.";
      return NextResponse.json({ error: msg, code: r?.code }, { status: 409 });
    }
    const [officers, name] = await Promise.all([memberIdsWithRole(id, ["admin", "co_admin"]), groupName(id)]);
    await notify(officers, { type: "coop_group_member_left", groupId: id, href: `/cooperatives/${id}/members`, title: "A member left", body: `${who.me.display_name} left ${name}.` });
    return NextResponse.json({ data: { ok: true } });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
