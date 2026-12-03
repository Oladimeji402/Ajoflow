-- savings_schemes: users could write this table directly (policy ALL on user_id). The create and edit routes now write with the
-- server client, scoped to the signed-in user, so app roles only need to READ their own schemes.
-- APPLY ONLY AFTER the code that uses the server client for /api/savings/schemes is deployed.
begin;
drop policy if exists users_own_schemes on public.savings_schemes;
create policy savings_schemes_select_own on public.savings_schemes for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.savings_schemes from anon, authenticated;
commit;
-- ROLLBACK: drop policy savings_schemes_select_own on public.savings_schemes; create policy users_own_schemes on public.savings_schemes for all using (user_id = auth.uid()) with check (user_id = auth.uid()); grant insert, update, delete on public.savings_schemes to authenticated;
