import { NextResponse } from "next/server";
import { z } from "zod";
import { badRequestResponse, requireUser, serverErrorResponse } from "@/lib/api/auth";
import { cooperativesEnabled } from "@/lib/cooperatives/flag";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { RATE_LIMITS, enforceRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";
import { listMonicreditBanks, resolveMonicreditAccount } from "@/lib/monicredit";
import { verifyUpload, KIND_MIME } from "@/lib/upload-verify";

const DOC_BUCKET = "coop-documents";
const DOC_PATH_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|pdf)$/i;

const createSchema = z.object({
  name: z.string().trim().min(3).max(160),
  registrationNo: z.string().trim().min(4).max(60),
  state: z.string().trim().min(2).max(40),
  planName: z.string().trim().min(2).max(80),
  planAmount: z.number().positive().max(10_000_000),
  planFrequency: z.enum(["Weekly", "Monthly"]),
  dueDay: z.string().trim().min(1).max(20),
  certificatePath: z.string().min(1).max(200),
  byeLawsPath: z.string().min(1).max(200),
  bankCode: z.string().trim().min(2).max(20),
  bankAccountNo: z.string().regex(/^\d{10}$/, "Account number must be 10 digits"),
});

/** List the cooperatives the signed-in user belongs to. Row-level security does the scoping. */
export async function GET() {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const auth = await requireUser();
    if (auth.error || !auth.user) return auth.error!;

    const { data: memberships, error } = await auth.supabase
      .from("coop_members")
      .select("group_id, role, status")
      .eq("user_id", auth.user.id)
      .in("status", ["active", "pending"]);

    // The migration may not be applied yet; report that instead of failing the page.
    if (error) return NextResponse.json({ data: [], available: false });

    const ids = (memberships ?? []).filter((m) => m.status === "active").map((m) => m.group_id);
    const pendingIds = (memberships ?? []).filter((m) => m.status === "pending").map((m) => m.group_id);

    // A pending member cannot read the cooperative row (that needs an active membership), so fetch just the name.
    let awaiting: { id: string; name: string }[] = [];
    if (pendingIds.length > 0) {
      const { data: pend } = await createSupabaseAdminClient().from("coop_groups").select("id, name").in("id", pendingIds);
      awaiting = pend ?? [];
    }
    if (ids.length === 0) return NextResponse.json({ data: [], awaiting, available: true });

    const { data: groups, error: groupsError } = await auth.supabase
      .from("coop_groups")
      .select("id, name, registration_no, state, status, rejection_reason, review_note, plan_name, plan_amount, plan_frequency, due_day, bank_name, bank_account_no, bank_account_name")
      .in("id", ids);
    if (groupsError) return serverErrorResponse(groupsError);

    const roleByGroup = new Map((memberships ?? []).map((m) => [m.group_id, m.role]));
    return NextResponse.json({
      available: true,
      awaiting,
      data: (groups ?? []).map((g) => ({ ...g, myRole: roleByGroup.get(g.id) ?? "member" })),
    });
  } catch (error) {
    return serverErrorResponse(error);
  }
}

/** Create a cooperative. It stays 'pending' until a platform admin verifies the documents. */
export async function POST(request: Request) {
  if (!cooperativesEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const auth = await requireUser();
    if (auth.error || !auth.user) return auth.error!;

    const limited = await enforceRateLimit(
      `coop-create:${auth.user.id}:${getClientIp(request)}`,
      RATE_LIMITS.moneySpend,
    );
    if (!limited.ok) return rateLimitResponse(limited.retryAfterSeconds);

    let body: unknown;
    try { body = await request.json(); } catch { return badRequestResponse("Invalid JSON."); }
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return badRequestResponse(parsed.error.issues[0]?.message ?? "Validation failed.");
    const d = parsed.data;

    const { data: profile } = await auth.supabase
      .from("profiles").select("name").eq("id", auth.user.id).maybeSingle();

    // Both documents are required. Re-verify the real bytes here even though the upload step already did:
    // a client can skip that step and send any path, so this is the check that counts.
    const admin = createSupabaseAdminClient();
    const docs: { kind: "certificate" | "bye_laws"; path: string; mime: string; size: number; sha256: string }[] = [];
    for (const [kind, path] of [["certificate", d.certificatePath], ["bye_laws", d.byeLawsPath]] as const) {
      if (!DOC_PATH_RE.test(path) || !path.startsWith(`${auth.user.id}/`)) return badRequestResponse("Invalid document upload.");
      const { data: blob } = await admin.storage.from(DOC_BUCKET).download(path);
      if (!blob) return badRequestResponse(`Please upload your ${kind === "certificate" ? "registration certificate" : "bye-laws"} again.`);
      const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
      const v = await verifyUpload(Buffer.from(await blob.arrayBuffer()), {
        allowed: ["jpeg", "png", "pdf"], maxBytes: 5 * 1024 * 1024,
        declaredMime: ext === "pdf" ? KIND_MIME.pdf : ext === "png" ? KIND_MIME.png : KIND_MIME.jpeg,
      });
      if (!v.ok) {
        await admin.storage.from(DOC_BUCKET).remove([path]).catch(() => {});
        return badRequestResponse(v.reason);
      }
      docs.push({ kind, path, mime: v.mime, size: v.bytes.length, sha256: v.sha256 });
    }
    if (docs[0]!.path === docs[1]!.path) return badRequestResponse("Upload two different documents.");

    // Never trust the account name from the browser. Look the bank and the account holder up ourselves.
    let bankName: string;
    let accountName: string;
    try {
      const banks = await listMonicreditBanks();
      const bank = banks.find((b) => String(b.code) === d.bankCode);
      if (!bank) return badRequestResponse("Choose a bank from the list.");
      const resolved = await resolveMonicreditAccount({ accountNumber: d.bankAccountNo, bankCode: d.bankCode });
      if (!resolved.account_name?.trim()) return badRequestResponse("We could not verify this bank account.");
      bankName = bank.name;
      accountName = resolved.account_name.trim();
    } catch {
      return badRequestResponse("We could not verify this bank account. Check the bank and account number.");
    }

    const { data, error } = await admin.rpc("coop_create_group", {
      p_user_id: auth.user.id,
      p_name: d.name,
      p_registration_no: d.registrationNo,
      p_state: d.state,
      p_plan_name: d.planName,
      p_plan_amount: d.planAmount,
      p_plan_frequency: d.planFrequency,
      p_due_day: d.dueDay,
      p_bank_name: bankName,
      p_bank_account_no: d.bankAccountNo,
      p_bank_account_name: accountName,
      p_display_name: profile?.name ?? auth.user.email ?? "Admin",
    });
    if (error) return serverErrorResponse(error);

    const result = data as { ok?: boolean; code?: string; group_id?: string } | null;
    if (!result?.ok) {
      if (result?.code === "too_many_pending") {
        return NextResponse.json({ error: "You already have 2 cooperatives waiting for verification. Wait for those to be reviewed first." }, { status: 429 });
      }
      if (result?.code === "registration_exists") {
        return NextResponse.json({ error: "A cooperative with this registration number already exists." }, { status: 409 });
      }
      return badRequestResponse(`Unable to create the cooperative (${result?.code ?? "unknown"}).`);
    }
    const { error: docError } = await admin.from("coop_documents").insert(
      docs.map((x) => ({
        group_id: result.group_id, kind: x.kind, storage_path: x.path, mime: x.mime,
        size_bytes: x.size, sha256: x.sha256, uploaded_by: auth.user!.id,
      })),
    );
    if (docError) return serverErrorResponse(docError);

    return NextResponse.json({ data: { id: result.group_id, status: "pending" } }, { status: 201 });
  } catch (error) {
    return serverErrorResponse(error);
  }
}
