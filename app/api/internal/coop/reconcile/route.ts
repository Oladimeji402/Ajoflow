import { NextResponse } from "next/server";
import { isCronAuthorized } from "@/lib/api/cron-auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Nightly check that every cooperative payment has exactly one matching wallet debit and the reverse.
 * Any problem raises an in-app alert for every platform admin. It never changes data.
 */
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const db = createSupabaseAdminClient();
    const { data, error } = await db.rpc("coop_reconcile");
    if (error) throw error;
    const r = data as { ok: boolean; missing_ledger: number; mismatched: number; orphaned_debits: number; contributions_total: number; ledger_total: number };

    if (!r.ok) {
      const { data: admins } = await db.from("profiles").select("id").eq("role", "admin").eq("status", "active");
      if (admins?.length) {
        await db.from("notifications").insert(admins.map((a) => ({
          user_id: a.id, type: "coop_reconciliation_alert", title: "Cooperative payments do not reconcile",
          body: `${r.orphaned_debits} debit(s) with no payment, ${r.missing_ledger} payment(s) with no debit, ${r.mismatched} mismatch(es). Open Cooperatives > Reconciliation.`,
          metadata: { href: "/admin/cooperatives/reconciliation" },
        })));
      }
    }
    return NextResponse.json({ data: { ok: r.ok, missing: r.missing_ledger, mismatched: r.mismatched, orphaned: r.orphaned_debits } });
  } catch (error) {
    console.error("[coop/reconcile]", error);
    return NextResponse.json({ error: "Reconciliation failed." }, { status: 500 });
  }
}
