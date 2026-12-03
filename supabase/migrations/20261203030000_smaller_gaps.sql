-- Smaller gaps: wallet freeze, two-person rule for cooperative role changes, and a "request changes" review outcome.
--
--  A. Wallet freeze. A frozen wallet cannot be spent through ANY path: the block is a trigger on the balance column, so every
--     existing and future debit routine is covered. Credits (deposits, refunds) still work. Admin corrections (wallet_adjust_apply)
--     may debit a frozen wallet.
--  B. Cooperative role changes: when another admin or co-admin exists, they must approve. A solo admin can still act (audited).
--  C. Cooperative applications: a reviewer can ask for changes (status 'changes_requested'); the applicant resubmits documents.

begin;

-- ===================================================================== A. wallet freeze
alter table public.profiles add column if not exists wallet_frozen boolean not null default false;
alter table public.profiles add column if not exists wallet_frozen_reason text;
alter table public.profiles add column if not exists wallet_frozen_at timestamptz;
alter table public.profiles add column if not exists wallet_frozen_by uuid references public.profiles (id) on delete set null;

create or replace function public.profiles_block_frozen_debit()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.wallet_frozen and new.wallet_balance < old.wallet_balance
     and coalesce(current_setting('app.admin_wallet_adjust', true), '') <> 'on' then
    raise exception 'wallet_frozen' using detail = 'This wallet is frozen.';
  end if;
  return new;
end; $$;
drop trigger if exists trg_profiles_block_frozen_debit on public.profiles;
create trigger trg_profiles_block_frozen_debit before update of wallet_balance on public.profiles
  for each row execute function public.profiles_block_frozen_debit();

create or replace function public.wallet_adjust_apply(p_actor uuid, p_user uuid, p_direction text, p_amount numeric, p_reason text, p_reference text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_before numeric(12,2); v_after numeric(12,2); v_ledger uuid;
begin
  select wallet_balance into v_before from public.profiles where id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'user_not_found'); end if;
  if p_direction = 'debit' and v_before < p_amount then return jsonb_build_object('ok', false, 'code', 'insufficient_balance', 'balance', v_before); end if;
  v_after := case when p_direction = 'credit' then v_before + p_amount else v_before - p_amount end;
  perform set_config('app.admin_wallet_adjust', 'on', true);   -- admin corrections may debit a frozen wallet
  update public.profiles set wallet_balance = v_after, updated_at = timezone('utc', now()) where id = p_user;
  insert into public.wallet_ledger (user_id, direction, amount, balance_before, balance_after, reason, reference, idempotency_key, actor_type, actor_id, metadata)
  values (p_user, p_direction, p_amount, v_before, v_after, 'Admin adjustment: ' || p_reason, p_reference, 'admin_adj:' || p_reference, 'admin', p_actor,
          jsonb_build_object('admin_action', 'manual_' || p_direction, 'admin_id', p_actor, 'justification', p_reason))
  returning id into v_ledger;
  return jsonb_build_object('ok', true, 'ledger_id', v_ledger, 'balance_before', v_before, 'balance_after', v_after);
end; $$;

create or replace function public.admin_wallet_freeze(p_actor uuid, p_user uuid, p_frozen boolean, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_cur boolean;
begin
  if not exists (select 1 from public.profiles where id = p_actor and role = 'admin' and status = 'active') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  if p_reason is null or length(trim(p_reason)) < 10 then return jsonb_build_object('ok', false, 'code', 'reason_too_short'); end if;
  select wallet_frozen into v_cur from public.profiles where id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'user_not_found'); end if;
  if v_cur = p_frozen then return jsonb_build_object('ok', false, 'code', case when p_frozen then 'already_frozen' else 'not_frozen' end); end if;
  update public.profiles set wallet_frozen = p_frozen,
    wallet_frozen_reason = case when p_frozen then trim(p_reason) else null end,
    wallet_frozen_at = case when p_frozen then timezone('utc', now()) else null end,
    wallet_frozen_by = case when p_frozen then p_actor else null end,
    updated_at = timezone('utc', now())
  where id = p_user;
  return jsonb_build_object('ok', true, 'code', case when p_frozen then 'frozen' else 'unfrozen' end);
end; $$;

-- ===================================================================== B. role-change approval
create table if not exists public.coop_role_change_requests (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.coop_groups (id) on delete restrict,
  user_id uuid not null references public.profiles (id) on delete restrict,
  from_role text not null,
  to_role text not null check (to_role in ('member', 'co_admin', 'fin_officer', 'auditor')),
  requested_by uuid not null references public.profiles (id) on delete restrict,
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decided_by uuid references public.profiles (id) on delete restrict,
  decided_at timestamptz,
  created_at timestamptz not null default timezone('utc', now())
);
create unique index if not exists coop_role_change_one_pending on public.coop_role_change_requests (group_id, user_id) where status = 'pending';
create index if not exists idx_coop_role_change_group on public.coop_role_change_requests (group_id, status, created_at desc);
alter table public.coop_role_change_requests enable row level security;
revoke all on public.coop_role_change_requests from anon, authenticated;
grant select on public.coop_role_change_requests to authenticated;
drop policy if exists coop_role_change_select on public.coop_role_change_requests;
create policy coop_role_change_select on public.coop_role_change_requests for select to authenticated
  using (user_id = auth.uid() or public.coop_my_role(group_id) in ('admin', 'co_admin', 'fin_officer', 'auditor'));

create or replace function public.coop_set_role(p_actor uuid, p_group_id uuid, p_user_id uuid, p_role text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current text;
begin
  if p_role not in ('member', 'co_admin', 'fin_officer', 'auditor') then
    return jsonb_build_object('ok', false, 'code', 'invalid_role');
  end if;
  if p_actor = p_user_id then
    return jsonb_build_object('ok', false, 'code', 'cannot_change_own_role');
  end if;

  perform 1 from public.coop_groups where id = p_group_id and status = 'active' for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'group_not_active');
  end if;

  if not exists (
    select 1 from public.coop_members where group_id = p_group_id and user_id = p_actor and status = 'active' and role = 'admin'
  ) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  select role into v_current from public.coop_members where group_id = p_group_id and user_id = p_user_id and status = 'active';
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_an_active_member');
  end if;
  if v_current = 'admin' then
    return jsonb_build_object('ok', false, 'code', 'cannot_change_admin');
  end if;

  -- Two-person rule: if another admin or co-admin exists, THEY must approve before the role changes.
  if exists (select 1 from public.coop_members where group_id = p_group_id and status = 'active' and role in ('admin', 'co_admin') and user_id <> p_actor and user_id <> p_user_id) then
    begin
      insert into public.coop_role_change_requests (group_id, user_id, from_role, to_role, requested_by) values (p_group_id, p_user_id, v_current, p_role, p_actor);
    exception when unique_violation then
      return jsonb_build_object('ok', false, 'code', 'already_pending');
    end;
    perform public.coop_audit_write(p_group_id, p_actor, 'role_change_requested', p_user_id, jsonb_build_object('from', v_current, 'to', p_role));
    return jsonb_build_object('ok', true, 'code', 'pending_approval');
  end if;

  update public.coop_members set role = p_role where group_id = p_group_id and user_id = p_user_id;
  perform public.coop_audit_write(p_group_id, p_actor, 'role_changed', p_user_id, jsonb_build_object('from', v_current, 'to', p_role, 'sole_approver', true));
  return jsonb_build_object('ok', true, 'code', 'success');
end;
$$;

create or replace function public.coop_decide_role_change(p_actor uuid, p_request uuid, p_decision text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare q public.coop_role_change_requests%rowtype; v_current text;
begin
  if p_decision not in ('approve', 'decline') then return jsonb_build_object('ok', false, 'code', 'invalid_decision'); end if;
  select * into q from public.coop_role_change_requests where id = p_request for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if q.status <> 'pending' then return jsonb_build_object('ok', false, 'code', 'not_pending'); end if;
  perform 1 from public.coop_groups where id = q.group_id and status = 'active' for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'group_not_active'); end if;
  if q.requested_by = p_actor then return jsonb_build_object('ok', false, 'code', 'cannot_decide_own'); end if;
  if p_actor = q.user_id then return jsonb_build_object('ok', false, 'code', 'cannot_decide_own'); end if;
  if not exists (select 1 from public.coop_members where group_id = q.group_id and user_id = p_actor and status = 'active' and role in ('admin', 'co_admin')) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  if p_decision = 'decline' then
    update public.coop_role_change_requests set status = 'declined', decided_by = p_actor, decided_at = timezone('utc', now()) where id = p_request;
    perform public.coop_audit_write(q.group_id, p_actor, 'role_change_declined', q.user_id, jsonb_build_object('from', q.from_role, 'to', q.to_role));
    return jsonb_build_object('ok', true, 'code', 'declined', 'group_id', q.group_id, 'user_id', q.user_id);
  end if;

  select role into v_current from public.coop_members where group_id = q.group_id and user_id = q.user_id and status = 'active' for update;
  if not found or v_current is distinct from q.from_role then
    update public.coop_role_change_requests set status = 'declined', decided_by = p_actor, decided_at = timezone('utc', now()) where id = p_request;
    return jsonb_build_object('ok', false, 'code', 'out_of_date');
  end if;
  update public.coop_members set role = q.to_role where group_id = q.group_id and user_id = q.user_id;
  update public.coop_role_change_requests set status = 'approved', decided_by = p_actor, decided_at = timezone('utc', now()) where id = p_request;
  perform public.coop_audit_write(q.group_id, p_actor, 'role_changed', q.user_id, jsonb_build_object('from', q.from_role, 'to', q.to_role, 'requested_by', q.requested_by));
  return jsonb_build_object('ok', true, 'code', 'approved', 'group_id', q.group_id, 'user_id', q.user_id, 'to_role', q.to_role);
end; $$;

-- ===================================================================== C. request changes on an application
alter table public.coop_groups drop constraint if exists coop_groups_status_check;
alter table public.coop_groups add constraint coop_groups_status_check check (status in ('pending', 'active', 'frozen', 'closed', 'rejected', 'changes_requested'));
alter table public.coop_groups add column if not exists review_note text;
alter table public.coop_groups add column if not exists changes_requested_at timestamptz;

create or replace function public.coop_resubmit(p_user uuid, p_group uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare g public.coop_groups%rowtype;
begin
  select * into g from public.coop_groups where id = p_group for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if g.created_by <> p_user then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  if g.status <> 'changes_requested' then return jsonb_build_object('ok', false, 'code', 'not_awaiting_changes'); end if;
  if (select count(*) from public.coop_documents where group_id = p_group) < 2 then return jsonb_build_object('ok', false, 'code', 'documents_missing'); end if;
  update public.coop_groups set status = 'pending', review_note = null, changes_requested_at = null where id = p_group;
  perform public.coop_audit_write(p_group, p_user, 'resubmitted', null, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'code', 'success');
end; $$;

-- ===================================================================== privileges
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('wallet_adjust_apply', 'admin_wallet_freeze', 'coop_set_role', 'coop_decide_role_change', 'coop_resubmit', 'profiles_block_frozen_debit')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;

commit;
