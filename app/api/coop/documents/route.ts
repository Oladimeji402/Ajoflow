import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, serverErrorResponse } from "@/lib/api/auth";
import { cooperativesEnabled } from "@/lib/cooperatives/flag";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { issueSignedUpload } from "@/lib/storage-signed-upload";
import { verifyUpload, kindFromMime, KIND_EXT, KIND_MIME } from "@/lib/upload-verify";
import { RATE_LIMITS, enforceRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";

const BUCKET = "coop-documents"; // private. Created by migration 20261201030000. No public URL.
const MAX_BYTES = 5 * 1024 * 1024;
const PATH_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|pdf)$/i;

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("issue"),
    contentType: z.string().min(1).max(100),
    fileSize: z.number().int().positive().max(MAX_BYTES, "The file is larger than 5 MB."),
  }),
  z.object({ action: z.literal("complete"), path: z.string().min(1).max(200) }),
]);

/**
 * Two-step upload of a registration document (certificate or bye-laws) to a PRIVATE bucket.
 *  issue    -> returns a one-time signed URL; the browser uploads the file straight to storage
 *  complete -> downloads what was actually uploaded, verifies the real bytes, re-encodes images, replaces the stored file
 * The browser's declared type is never trusted.
 */
export async function POST(request: Request) {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const auth = await requireUser();
    if (auth.error || !auth.user) return auth.error!;

    const limited = await enforceRateLimit(`coop-docs:${auth.user.id}:${getClientIp(request)}`, RATE_LIMITS.moneySpend);
    if (!limited.ok) return rateLimitResponse(limited.retryAfterSeconds);

    const raw = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });

    if (parsed.data.action === "issue") {
      const kind = kindFromMime(parsed.data.contentType);
      if (!kind) return NextResponse.json({ error: "Only JPG, PNG or PDF files are accepted." }, { status: 400 });
      const path = `${auth.user.id}/${crypto.randomUUID()}.${KIND_EXT[kind]}`;
      const signed = await issueSignedUpload({ bucket: BUCKET, path });
      return NextResponse.json({ data: { path: signed.path, signedUrl: signed.signedUrl, token: signed.token } });
    }

    const { path } = parsed.data;
    if (!PATH_RE.test(path) || !path.startsWith(`${auth.user.id}/`)) {
      return NextResponse.json({ error: "Invalid document." }, { status: 400 });
    }
    const admin = createSupabaseAdminClient();
    const { data: blob, error: dlError } = await admin.storage.from(BUCKET).download(path);
    if (dlError || !blob) return NextResponse.json({ error: "We could not find the uploaded file. Please upload it again." }, { status: 400 });

    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    const verdict = await verifyUpload(Buffer.from(await blob.arrayBuffer()), {
      allowed: ["jpeg", "png", "pdf"],
      maxBytes: MAX_BYTES,
      declaredMime: ext === "pdf" ? KIND_MIME.pdf : ext === "png" ? KIND_MIME.png : KIND_MIME.jpeg,
    });
    if (!verdict.ok) {
      await admin.storage.from(BUCKET).remove([path]).catch(() => {});
      return NextResponse.json({ error: verdict.reason }, { status: 400 });
    }
    const { error: replaceError } = await admin.storage.from(BUCKET).upload(path, verdict.bytes, { contentType: verdict.mime, upsert: true });
    if (replaceError) return serverErrorResponse(replaceError);

    return NextResponse.json({ data: { path, mime: verdict.mime, size: verdict.bytes.length } });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
