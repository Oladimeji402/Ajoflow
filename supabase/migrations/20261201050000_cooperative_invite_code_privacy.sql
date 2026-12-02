-- Keep the invite code out of reach of ordinary members.
-- RLS lets every active member read their cooperative's row; without this, a member could read invite_code
-- directly through the API and hand it out. Officers read it only through the server (service role) after a role check.
-- Column-level privileges: authenticated users may read every column EXCEPT invite_code and invite_expires_at.

begin;

revoke select on public.coop_groups from authenticated;
grant select (
  id, name, registration_no, state, status, plan_name, plan_amount, plan_frequency, due_day,
  bank_name, bank_account_no, bank_account_name, verified_at, verified_by, rejection_reason, created_by, created_at
) on public.coop_groups to authenticated;

commit;

-- ROLLBACK: grant select on public.coop_groups to authenticated;
