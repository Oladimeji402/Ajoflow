import { NextResponse } from "next/server";
import { z } from "zod";
import { badRequestResponse, requireUser, serverErrorResponse } from "@/lib/api/auth";
import { cooperativesEnabled } from "@/lib/cooperatives/flag";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { verifyUpload, KIND_MIME } from "@/lib/upload-verify";
import { RATE_LIMITS, enforceRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";

const DOC_BUCKET = "coop-documents";
const PATH_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|pdf)$/i;
const bodySchema = z.object({ certificatePath: z.string().max(200).optional(), byeLawsPath: z.string().max(200).optional() })
  .refine((b) => b.certificatePath || b.byeLawsPath, { message: "Upload at least one document." });

/**
 * The applicant answers a "changes requested" review: replace one or both documents, then send it back for review.
 * Only the person who registered the cooperative can do this. Files are re-verified on the server like at registration.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const { id } = await ctx.params;
    if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const auth = await requireUser();
    if (auth.error || !auth.user) return auth.error!;
    const limited = await enforceRateLimit(`coop-resubmit:${auth.user.id}:${getClientIp(request)}`, RATE_LIMITS.moneySpend);
    if (!limited.ok) return rateLimitResponse(limited.retryAfterSeconds);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequestResponse(parsed.error.issues[0]?.message ?? "Invalid request.");

    const admin = createSupabaseAdminClient();
    const { data: group } = await admin.from("coop_groups").select("id, status, created_by").eq("id", id).maybeSingle();
    if (!group || group.created_by !== auth.user.id) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (group.status !== "changes_requested") return NextResponse.json({ error: "This application is not waiting for changes." }, { status: 409 });

    const replaced: string[] = [];
    for (const [kind, path] of [["certificate", parsed.data.certificatePath], ["bye_laws", parsed.data.byeLawsPath]] as const) {
      if (!path) continue;
      if (!PATH_RE.test(path) || !path.startsWith(`${auth.user.id}/`)) return badRequestResponse("Invalid document upload.");
      const { data: blob } = await admin.storage.from(DOC_BUCKET).download(path);
      if (!blob) return badRequestResponse("Please upload the document again.");
      const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
      const v = await verifyUpload(Buffer.from(await blob.arrayBuffer()), {
        allowed: ["jpeg", "png", "pdf"], maxBytes: 5 * 1024 * 1024,
        declaredMime: ext === "pdf" ? KIND_MIME.pdf : ext === "png" ? KIND_MIME.png : KIND_MIME.jpeg,
      });
      if (!v.ok) { await admin.storage.from(DOC_BUCKET).remove([path]).catch(() => {}); return badRequestResponse(v.reason); }

      const { data: old } = await admin.from("coop_documents").select("storage_path").eq("group_id", id).eq("kind", kind).maybeSingle();
      const { error: upErr } = await admin.from("coop_documents").upsert(
        { group_id: id, kind, storage_path: path, mime: v.mime, size_bytes: v.bytes.length, sha256: v.sha256, uploaded_by: auth.user.id, created_at: new Date().toISOString() },
        { onConflict: "group_id,kind" },
      );
      if (upErr) return serverErrorResponse(upErr);
      if (old?.storage_path && old.storage_path !== path) replaced.push(old.storage_path);
    }
    if (replaced.length) await admin.storage.from(DOC_BUCKET).remove(replaced).catch(() => {});

    const { data, error } = await admin.rpc("coop_resubmit", { p_user: auth.user.id, p_group: id });
    if (error) return serverErrorResponse(error);
    const r = data as { ok?: boolean; code?: string } | null;
    if (!r?.ok) return NextResponse.json({ error: r?.code === "documents_missing" ? "Both documents must be on file." : "It could not be resubmitted." }, { status: 409 });

    // Tell platform admins it is back in the queue (in-app).
    const { data: admins } = await admin.from("profiles").select("id").eq("role", "admin").eq("status", "active");
    if (admins?.length) await admin.from("notifications").insert(admins.map((a) => ({ user_id: a.id, type: "coop_group_resubmitted", title: "A cooperative was resubmitted", body: "An applicant answered a request for changes. It is back in the verification queue.", metadata: { href: `/admin/cooperatives/${id}` } })));
    return NextResponse.json({ data: { ok: true } });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
