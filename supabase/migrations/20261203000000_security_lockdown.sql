-- SECURITY LOCKDOWN (pen-test follow-up, 2026-12-01 findings).
-- Everything here only REMOVES access or adds a guard. Data is untouched.
--
-- Safe to apply before any code deploy: it does not touch savings_schemes (that is migration 20261203010000, applied
-- after the code that writes it with the server client is live).
--
--  1. TRUNCATE / TRIGGER / REFERENCES removed from app roles on every public table.
--  2. Retired group tables (contributions, group_members, groups, payouts) become read-only for app roles.
--  3. savings_deposits, individual_savings_contributions, payment_allocations: users could write these directly, so they could
--     fabricate "paid" savings. Nothing in the three apps writes them as a user (server code uses the service client).
--  4. individual_savings_goals: users keep create/update through the API, but only the columns the API sets (total_saved,
--     auto_debit etc. can no longer be forged).
--  5. user_sessions: users could un-revoke a session an admin ended. User write policies removed.
--  6. marketer tables: marketers could insert withdrawal requests / task rows directly. All real writes use the service client.
--  7. get_settlement_summary / calculate_available_balance: any logged-in user could read company finances. Now admin or service only.

begin;

-- 1 ---------------------------------------------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' loop
    execute format('revoke truncate, trigger, references on public.%I from anon, authenticated', r.table_name);
  end loop;
end $$;

-- 2 ---------------------------------------------------------------------------------------------------------------
revoke insert, update, delete on public.contributions, public.group_members, public.groups, public.payouts from anon, authenticated;
drop policy if exists contributions_insert_own on public.contributions;
drop policy if exists contributions_update_own_or_admin on public.contributions;
drop policy if exists group_members_delete_self_or_admin on public.group_members;
drop policy if exists group_members_insert_self_or_admin on public.group_members;
drop policy if exists groups_delete_admin_only on public.groups;
drop policy if exists groups_insert_admin_only on public.groups;
drop policy if exists groups_update_admin_only on public.groups;
drop policy if exists payouts_update_admin_only on public.payouts;

-- 3 ---------------------------------------------------------------------------------------------------------------
drop policy if exists users_own_deposits on public.savings_deposits;
create policy savings_deposits_select_own on public.savings_deposits for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.savings_deposits from anon, authenticated;

drop policy if exists isc_insert_own on public.individual_savings_contributions;
drop policy if exists isc_update_own_or_admin on public.individual_savings_contributions;
revoke insert, update, delete on public.individual_savings_contributions from anon, authenticated;

drop policy if exists pa_insert_own on public.payment_allocations;
revoke insert, update, delete on public.payment_allocations from anon, authenticated;

-- 4 ---------------------------------------------------------------------------------------------------------------
revoke insert, update on public.individual_savings_goals from anon, authenticated;
grant insert (user_id, festive_period_id, name, description, target_amount, target_date, savings_start_date, frequency, contribution_amount, priority)
  on public.individual_savings_goals to authenticated;
grant update (name, description, priority, status) on public.individual_savings_goals to authenticated;

-- 5 ---------------------------------------------------------------------------------------------------------------
drop policy if exists "Users can insert their own sessions" on public.user_sessions;
drop policy if exists "Users can update their own sessions" on public.user_sessions;

-- 6 ---------------------------------------------------------------------------------------------------------------
drop policy if exists marketer_task_completions_own_insert on public.marketer_task_completions;
drop policy if exists marketer_tasks_own_update on public.marketer_tasks;
drop policy if exists marketer_withdrawals_own_insert on public.marketer_withdrawal_requests;

-- 7 ---------------------------------------------------------------------------------------------------------------
-- Each original is renamed to <name>_internal (service role only) and replaced by a wrapper with the SAME signature that
-- checks the caller first. Written dynamically so the wrapper always matches the original's arguments and return type.
do $$
declare r record; v_names text;
begin
  for r in
    select p.oid, p.proname, pg_get_function_arguments(p.oid) as args, pg_get_function_identity_arguments(p.oid) as idargs,
           pg_get_function_result(p.oid) as ret, p.proargnames as names
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in ('get_settlement_summary', 'calculate_available_balance')
      and not exists (select 1 from pg_proc q where q.pronamespace = 'public'::regnamespace and q.proname = p.proname || '_internal')
  loop
    select coalesce(string_agg(quote_ident(n), ', '), '') into v_names from unnest(coalesce(r.names, '{}'::text[])) as n;
    execute format('alter function public.%I(%s) rename to %I', r.proname, r.idargs, r.proname || '_internal');
    execute format('revoke execute on function public.%I(%s) from public, anon, authenticated', r.proname || '_internal', r.idargs);
    execute format('grant execute on function public.%I(%s) to service_role', r.proname || '_internal', r.idargs);
    execute format($f$
      create function public.%1$I(%2$s) returns %3$s language plpgsql security definer set search_path = public as $b$
      begin
        if not (coalesce(auth.role(), '') = 'service_role' or public.is_admin(auth.uid())) then
          raise exception 'forbidden' using errcode = '42501';
        end if;
        return public.%4$I(%5$s);
      end $b$;
    $f$, r.proname, r.args, r.ret, r.proname || '_internal', v_names);
    execute format('revoke execute on function public.%I(%s) from public, anon', r.proname, r.idargs);
    execute format('grant execute on function public.%I(%s) to authenticated, service_role', r.proname, r.idargs);
  end loop;
end $$;

commit;

-- ROLLBACK (manual, reopens the holes):
--   grant insert, update, delete on <table> to authenticated;  -- and re-create the dropped policies from the earlier migrations
--   alter function public.<name>_internal(...) rename to <name>;  -- after dropping the wrapper
