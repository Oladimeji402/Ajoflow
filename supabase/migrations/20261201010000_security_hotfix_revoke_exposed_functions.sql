-- SECURITY HOTFIX: stop anonymous and ordinary users from calling money-moving SECURITY DEFINER functions.
--
-- Found by pen test (2026-12-01): with only the public anon key, anyone could call
-- credit_wallet_balance(user_id, amount) / debit_wallet_balance(user_id, amount) on ANY user.
-- Neither function checks the caller, and neither is called anywhere in the three apps.
-- record_settlement / complete_settlement / revoke_all_user_sessions were also callable by anon.
--
-- Scope is deliberately narrow: REVOKE EXECUTE only. No function body, table, policy or data is changed.
-- Every function below is either unused by the apps, or called only through the service-role client
-- (verified by searching Ajoflow-user, Ajoflow-admin and Ajoflow-marketer for .rpc("<name>")).
-- service_role keeps EXECUTE, and SECURITY DEFINER functions that call these internally are unaffected.
--
-- NOT touched on purpose (still need a follow-up):
--   get_settlement_summary, calculate_available_balance : called with an admin's logged-in session by the admin app,
--     so only anon is revoked here. Any logged-in user can still read company finance figures until these
--     get an in-function admin check.
--   mark_contribution_payment_success : caller's client type is unclear.
--   is_admin, is_group_member, get_passbook_activation_fee : used inside RLS policies / client code.

begin;

-- Fully lock down: not callable by public, anon or authenticated (all overloads).
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname = any (array[
        'credit_wallet_balance', 'debit_wallet_balance',
        'record_settlement', 'complete_settlement',
        'revoke_all_user_sessions',
        'calculate_liquidity', 'calculate_total_obligations', 'calculate_total_payouts', 'calculate_total_settled',
        'refresh_goal_total_saved', 'refresh_user_contribution_totals',
        'join_group_member', 'leave_group_member'
      ])
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;

-- Admin dashboard still calls these with a logged-in session: block anonymous callers only.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname = any (array['get_settlement_summary', 'calculate_available_balance'])
  loop
    execute format('revoke execute on function %s from public, anon', r.sig);
    execute format('grant execute on function %s to authenticated, service_role', r.sig);
  end loop;
end $$;

commit;

-- ROLLBACK (re-opens the hole; only if something legitimate broke):
--   grant execute on function public.<name>(<args>) to anon, authenticated;
