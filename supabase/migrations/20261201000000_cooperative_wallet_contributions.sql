-- Cooperative contributions paid from the member's AjoFlow wallet.
--
-- STATUS: DRAFT. NOT APPLIED to any database. Review, then test on a scratch/staging
-- Supabase project before running anywhere that holds real money.
--
-- Scope (deliberately small):
--   * coop_groups, coop_members (one role per member), coop_contributions (append-only)
--   * coop_create_group()        - creator becomes admin, group starts 'pending'
--   * coop_pay_from_wallet()     - atomic wallet debit + contribution row, idempotent
-- Not included yet: invites, outflows/approvals, disputes, reconciliation (UI is still mock).
--
-- Money model: member funds their wallet via the existing Monicredit virtual account, then
-- pays the cooperative from the wallet. This is the same custody pattern the savings product
-- uses today. It is a stop-gap: see the research report for the regulatory caveats.
--
-- Safety properties (differences from pay_individual_savings_from_wallet):
--   * amounts are numeric(12,2), never truncated to bigint
--   * caller supplies an idempotency key; a retry returns the original result and never debits twice
--   * suspended / inactive profiles cannot spend
--   * all functions are service_role only, EXECUTE explicitly revoked from public/anon/authenticated
--   * tables are select-only for authenticated users through RLS; no direct writes

begin;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.coop_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 3 and 160),
  registration_no text not null,
  state text not null,
  status text not null default 'pending' check (status in ('pending', 'active', 'frozen', 'closed')),
  plan_name text not null default 'Monthly savings',
  plan_amount numeric(12,2) not null check (plan_amount > 0),
  plan_frequency text not null default 'Monthly' check (plan_frequency in ('Weekly', 'Monthly')),
  due_day text not null default '5th',
  bank_name text,
  bank_account_no text check (bank_account_no is null or bank_account_no ~ '^[0-9]{10}$'),
  bank_account_name text,
  verified_at timestamptz,
  verified_by uuid references public.profiles (id) on delete restrict,
  created_by uuid not null references public.profiles (id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  unique (registration_no)
);

create table if not exists public.coop_members (
  group_id uuid not null references public.coop_groups (id) on delete restrict,
  user_id uuid not null references public.profiles (id) on delete restrict,
  -- One role per person per cooperative (separation of duties by construction).
  role text not null default 'member' check (role in ('member', 'admin', 'co_admin', 'fin_officer', 'auditor')),
  status text not null default 'pending' check (status in ('pending', 'active', 'suspended', 'exited')),
  member_no text,
  display_name text not null,
  joined_at timestamptz,
  primary key (group_id, user_id)
);

create table if not exists public.coop_contributions (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  member_id uuid not null,
  amount numeric(12,2) not null check (amount > 0),
  period_label text not null,
  source text not null default 'wallet' check (source in ('wallet')),
  reference text not null unique,
  idempotency_key text not null,
  wallet_ledger_id uuid references public.wallet_ledger (id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  unique (group_id, idempotency_key),
  foreign key (group_id, member_id) references public.coop_members (group_id, user_id) on delete restrict
);

create index if not exists idx_coop_members_user on public.coop_members (user_id);
create index if not exists idx_coop_contributions_group on public.coop_contributions (group_id, created_at desc);
create index if not exists idx_coop_contributions_member on public.coop_contributions (group_id, member_id, created_at desc);

-- Contributions are an append-only record: corrections are new rows, never edits.
create or replace function public.coop_block_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'coop_contributions is append-only';
end;
$$;

drop trigger if exists coop_contributions_no_update on public.coop_contributions;
create trigger coop_contributions_no_update
  before update or delete on public.coop_contributions
  for each row execute function public.coop_block_mutation();

drop trigger if exists coop_contributions_no_truncate on public.coop_contributions;
create trigger coop_contributions_no_truncate
  before truncate on public.coop_contributions
  for each statement execute function public.coop_block_mutation();

-- ---------------------------------------------------------------------------
-- RLS: select only. Helper reads coop_members without recursion (security definer).
-- ---------------------------------------------------------------------------
create or replace function public.coop_my_role(p_group_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role
  from public.coop_members
  where group_id = p_group_id and user_id = auth.uid() and status = 'active'
$$;

revoke all on function public.coop_my_role(uuid) from public, anon;
grant execute on function public.coop_my_role(uuid) to authenticated;

alter table public.coop_groups enable row level security;
alter table public.coop_members enable row level security;
alter table public.coop_contributions enable row level security;

revoke all on public.coop_groups, public.coop_members, public.coop_contributions from anon, authenticated;
grant select on public.coop_groups, public.coop_members, public.coop_contributions to authenticated;

drop policy if exists coop_groups_select on public.coop_groups;
create policy coop_groups_select on public.coop_groups
  for select to authenticated
  using (public.coop_my_role(id) is not null or created_by = auth.uid());

-- A member sees their own row; officers and the auditor see everyone in the cooperative.
-- (display_name and member_no only; profiles, BVN and NIN are never joined here.)
drop policy if exists coop_members_select on public.coop_members;
create policy coop_members_select on public.coop_members
  for select to authenticated
  using (
    user_id = auth.uid()
    or public.coop_my_role(group_id) in ('admin', 'co_admin', 'fin_officer', 'auditor')
  );

drop policy if exists coop_contributions_select on public.coop_contributions;
create policy coop_contributions_select on public.coop_contributions
  for select to authenticated
  using (
    member_id = auth.uid()
    or public.coop_my_role(group_id) in ('admin', 'co_admin', 'fin_officer', 'auditor')
  );

-- ---------------------------------------------------------------------------
-- coop_create_group: creator becomes the admin; the group waits for platform verification.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- coop_pay_from_wallet: atomic, idempotent.
-- ---------------------------------------------------------------------------
create or replace function public.coop_pay_from_wallet(
  p_user_id uuid,
  p_group_id uuid,
  p_amount numeric,
  p_period_label text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amount numeric(12,2) := round(p_amount, 2);
  v_before numeric(12,2);
  v_after numeric(12,2);
  v_status text;
  v_existing public.coop_contributions%rowtype;
  v_ledger_id uuid;
  v_contribution_id uuid;
  v_reference text;
  v_now timestamptz := timezone('utc', now());
begin
  if v_amount is null or v_amount <= 0 then
    return jsonb_build_object('ok', false, 'code', 'invalid_amount');
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) < 8 then
    return jsonb_build_object('ok', false, 'code', 'missing_idempotency_key');
  end if;

  -- Serialise every spend by this user first, so two concurrent retries cannot both pass.
  select wallet_balance, status into v_before, v_status
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'user_not_found');
  end if;
  if v_status is distinct from 'active' then
    return jsonb_build_object('ok', false, 'code', 'user_not_active');
  end if;

  -- Replay of the same intent: return the original result, debit nothing.
  select * into v_existing
  from public.coop_contributions
  where group_id = p_group_id and idempotency_key = p_idempotency_key;

  if found then
    if v_existing.member_id <> p_user_id or v_existing.amount <> v_amount then
      return jsonb_build_object('ok', false, 'code', 'idempotency_conflict');
    end if;
    return jsonb_build_object('ok', true, 'code', 'replayed', 'contribution_id', v_existing.id, 'reference', v_existing.reference);
  end if;

  if not exists (select 1 from public.coop_groups where id = p_group_id and status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'group_not_active');
  end if;
  if not exists (
    select 1 from public.coop_members
    where group_id = p_group_id and user_id = p_user_id and status = 'active'
  ) then
    return jsonb_build_object('ok', false, 'code', 'not_a_member');
  end if;

  if v_before < v_amount then
    return jsonb_build_object('ok', false, 'code', 'insufficient_balance');
  end if;

  v_after := v_before - v_amount;
  v_reference := 'COOP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));

  update public.profiles
  set wallet_balance = v_after, updated_at = v_now
  where id = p_user_id;

  insert into public.wallet_ledger (
    user_id, direction, amount, balance_before, balance_after, reason,
    reference, idempotency_key, actor_type, metadata
  )
  values (
    p_user_id, 'debit', v_amount, v_before, v_after, 'coop_contribution',
    v_reference, 'coop_pay:' || p_group_id::text || ':' || p_idempotency_key, 'system',
    jsonb_build_object('groupId', p_group_id, 'periodLabel', p_period_label)
  )
  returning id into v_ledger_id;

  insert into public.coop_contributions (
    group_id, member_id, amount, period_label, source, reference, idempotency_key, wallet_ledger_id
  )
  values (
    p_group_id, p_user_id, v_amount, p_period_label, 'wallet', v_reference, p_idempotency_key, v_ledger_id
  )
  returning id into v_contribution_id;

  return jsonb_build_object(
    'ok', true, 'code', 'success',
    'contribution_id', v_contribution_id, 'reference', v_reference, 'balance_after', v_after
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Lock the write functions down to service_role (never rely on default privileges).
-- ---------------------------------------------------------------------------
revoke execute on function public.coop_create_group(uuid, text, text, text, text, numeric, text, text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.coop_pay_from_wallet(uuid, uuid, numeric, text, text) from public, anon, authenticated;
grant execute on function public.coop_create_group(uuid, text, text, text, text, numeric, text, text, text, text, text, text) to service_role;
grant execute on function public.coop_pay_from_wallet(uuid, uuid, numeric, text, text) to service_role;

commit;

-- ---------------------------------------------------------------------------
-- ROLLBACK (manual): drop in reverse order after confirming no real contributions exist.
--   drop function public.coop_pay_from_wallet(uuid, uuid, numeric, text, text);
--   drop function public.coop_create_group(uuid, text, text, text, text, numeric, text, text, text, text, text, text);
--   drop table public.coop_contributions; drop table public.coop_members; drop table public.coop_groups;
--   drop function public.coop_my_role(uuid); drop function public.coop_block_mutation();
--
-- ACTIVATION (manual, admin only): a pending group goes live only after document review:
--   update public.coop_groups set status='active', verified_at=now(), verified_by='<admin uuid>' where id='<group id>';
-- ---------------------------------------------------------------------------
