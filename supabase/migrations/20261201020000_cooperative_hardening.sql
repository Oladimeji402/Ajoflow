-- Cooperative hardening (pen-test follow-up). Additive: replaces coop_create_group with the same signature.
--   * at most 2 cooperatives per user may be awaiting verification at once (registration spam / squatting)
-- Privileges are re-stated: service_role only.

begin;

create or replace function public.coop_create_group(
  p_user_id uuid,
  p_name text,
  p_registration_no text,
  p_state text,
  p_plan_name text,
  p_plan_amount numeric,
  p_plan_frequency text,
  p_due_day text,
  p_bank_name text,
  p_bank_account_no text,
  p_bank_account_name text,
  p_display_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_id uuid;
begin
  if not exists (select 1 from public.profiles where id = p_user_id and status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'user_not_active');
  end if;

  -- Abuse control: a user may have at most 2 cooperatives waiting for verification at once.
  if (select count(*) from public.coop_groups where created_by = p_user_id and status = 'pending') >= 2 then
    return jsonb_build_object('ok', false, 'code', 'too_many_pending');
  end if;

  if exists (select 1 from public.coop_groups where registration_no = trim(p_registration_no)) then
    return jsonb_build_object('ok', false, 'code', 'registration_exists');
  end if;

  insert into public.coop_groups (
    name, registration_no, state, plan_name, plan_amount, plan_frequency, due_day,
    bank_name, bank_account_no, bank_account_name, created_by
  )
  values (
    trim(p_name), trim(p_registration_no), p_state, p_plan_name, p_plan_amount::numeric(12,2),
    p_plan_frequency, p_due_day, p_bank_name, p_bank_account_no, p_bank_account_name, p_user_id
  )
  returning id into v_group_id;

  insert into public.coop_members (group_id, user_id, role, status, member_no, display_name, joined_at)
  values (v_group_id, p_user_id, 'admin', 'active', '001', trim(p_display_name), timezone('utc', now()));

  return jsonb_build_object('ok', true, 'code', 'success', 'group_id', v_group_id);
end;
$$;


revoke execute on function public.coop_create_group(uuid, text, text, text, text, numeric, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.coop_create_group(uuid, text, text, text, text, numeric, text, text, text, text, text, text) to service_role;

commit;
