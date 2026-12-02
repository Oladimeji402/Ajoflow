-- Cooperative lifecycle, audit trail, disputes, admin notes and reconciliation.
--
--  coop_audit            append-only record of every membership / role / invite action (item 10)
--  coop_leave, coop_set_member_status, coop_transfer_admin   member lifecycle (item 7)
--  coop_disputes + coop_dispute_messages                     member queries on payments (item 12)
--  coop_admin_notes      internal staff notes on an application (item 14)
--  coop_reconcile()      checks every cooperative payment against the wallet ledger (item 11)
--
-- Existing functions are replaced with the SAME signatures, each now also writing an audit row.
-- Everything is service_role only except SELECT policies on disputes (own + officers), mirroring the other coop tables.

begin;

-- ---------------------------------------------------------------------------
-- Audit trail (append-only)
-- ---------------------------------------------------------------------------
create table if not exists public.coop_audit (
  id bigint generated always as identity primary key,
  group_id uuid not null references public.coop_groups (id) on delete restrict,
  actor_id uuid references public.profiles (id) on delete restrict,
  action text not null,
  target_user uuid,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_coop_audit_group on public.coop_audit (group_id, created_at desc);
alter table public.coop_audit enable row level security;
revoke all on public.coop_audit from anon, authenticated;

create or replace function public.coop_block_audit_mutation() returns trigger language plpgsql as $$
begin raise exception 'coop_audit is append-only'; end; $$;
drop trigger if exists coop_audit_no_update on public.coop_audit;
create trigger coop_audit_no_update before update or delete on public.coop_audit for each row execute function public.coop_block_audit_mutation();
drop trigger if exists coop_audit_no_truncate on public.coop_audit;
create trigger coop_audit_no_truncate before truncate on public.coop_audit for each statement execute function public.coop_block_audit_mutation();

create or replace function public.coop_audit_write(p_group uuid, p_actor uuid, p_action text, p_target uuid, p_detail jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.coop_audit (group_id, actor_id, action, target_user, detail) values (p_group, p_actor, p_action, p_target, coalesce(p_detail, '{}'::jsonb));
$$;

-- ---------------------------------------------------------------------------
-- Existing functions, now audited (same signatures)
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

  -- Abuse control: a user may have at most 2 cooperatives waiting for verification at once.
  if (select count(*) from public.coop_groups where created_by = p_user_id and status = 'pending') >= 2 then
    return jsonb_build_object('ok', false, 'code', 'too_many_pending');
  end if;

  -- A rejected application does not block the real cooperative from registering the same number.
  if exists (select 1 from public.coop_groups where registration_no = trim(p_registration_no) and status <> 'rejected') then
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

  perform public.coop_audit_write(v_group_id, p_user_id, 'created', null, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'code', 'success', 'group_id', v_group_id);
end;
$$;

create or replace function public.coop_set_invite_code(p_actor uuid, p_group_id uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.coop_members
    where group_id = p_group_id and user_id = p_actor and status = 'active' and role in ('admin', 'co_admin')
  ) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if not exists (select 1 from public.coop_groups where id = p_group_id and status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'group_not_active');
  end if;
  if p_code is null or p_code !~ '^[A-HJ-NP-Z2-9]{8}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_code_format');
  end if;

  begin
    update public.coop_groups
    set invite_code = p_code, invite_expires_at = timezone('utc', now()) + interval '30 days'
    where id = p_group_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'code_taken');
  end;

  perform public.coop_audit_write(p_group_id, p_actor, 'invite_code_rotated', null, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'code', 'success');
end;
$$;

create or replace function public.coop_request_join(p_user_id uuid, p_code text, p_display_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  g public.coop_groups%rowtype;
  m public.coop_members%rowtype;
  v_name text := trim(coalesce(p_display_name, ''));
  v_pending int;
  v_exists boolean;
begin
  if length(v_name) < 2 or length(v_name) > 80 then
    return jsonb_build_object('ok', false, 'code', 'invalid_name');
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id and status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'user_not_active');
  end if;

  select * into g
  from public.coop_groups
  where invite_code = upper(trim(coalesce(p_code, '')))
    and status = 'active'
    and invite_expires_at > timezone('utc', now());
  if not found then
    return jsonb_build_object('ok', false, 'code', 'invalid_code');
  end if;

  select * into m from public.coop_members where group_id = g.id and user_id = p_user_id for update;
  v_exists := found;  -- FOUND is overwritten by the next query, so capture it now
  if v_exists then
    if m.status = 'active' then return jsonb_build_object('ok', false, 'code', 'already_member', 'group_id', g.id); end if;
    if m.status = 'pending' then return jsonb_build_object('ok', true, 'code', 'already_requested', 'group_id', g.id); end if;
    if m.status = 'suspended' then return jsonb_build_object('ok', false, 'code', 'not_allowed'); end if;
  end if;

  select count(*) into v_pending from public.coop_members where user_id = p_user_id and status = 'pending';
  if v_pending >= 5 then
    return jsonb_build_object('ok', false, 'code', 'too_many_pending');
  end if;

  if v_exists then  -- previously declined or left: allow a fresh request
    update public.coop_members set status = 'pending', display_name = v_name, joined_at = null where group_id = g.id and user_id = p_user_id;
  else
    insert into public.coop_members (group_id, user_id, role, status, display_name) values (g.id, p_user_id, 'member', 'pending', v_name);
  end if;

  perform public.coop_audit_write(g.id, p_user_id, 'join_requested', p_user_id, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'code', 'success', 'group_id', g.id);
end;
$$;

create or replace function public.coop_decide_join(p_actor uuid, p_group_id uuid, p_user_id uuid, p_decision text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next int;
  v_rows int;
begin
  if p_decision not in ('approve', 'decline') then
    return jsonb_build_object('ok', false, 'code', 'invalid_decision');
  end if;
  if p_actor = p_user_id then
    return jsonb_build_object('ok', false, 'code', 'cannot_decide_own');
  end if;

  -- Serialise decisions per cooperative: member numbers are assigned under this lock.
  perform 1 from public.coop_groups where id = p_group_id and status = 'active' for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'group_not_active');
  end if;

  if not exists (
    select 1 from public.coop_members
    where group_id = p_group_id and user_id = p_actor and status = 'active' and role in ('admin', 'co_admin')
  ) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  if p_decision = 'approve' then
    select coalesce(max(member_no::int), 0) + 1 into v_next
    from public.coop_members where group_id = p_group_id and member_no ~ '^[0-9]{1,6}$';

    update public.coop_members
    set status = 'active', joined_at = timezone('utc', now()), member_no = lpad(v_next::text, 3, '0')
    where group_id = p_group_id and user_id = p_user_id and status = 'pending';
  else
    update public.coop_members set status = 'exited'
    where group_id = p_group_id and user_id = p_user_id and status = 'pending';
  end if;

  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('ok', false, 'code', 'not_pending');
  end if;
  perform public.coop_audit_write(p_group_id, p_actor, case when p_decision = 'approve' then 'join_approved' else 'join_declined' end, p_user_id, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'code', 'success');
end;
$$;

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

  update public.coop_members set role = p_role where group_id = p_group_id and user_id = p_user_id;
  perform public.coop_audit_write(p_group_id, p_actor, 'role_changed', p_user_id, jsonb_build_object('from', v_current, 'to', p_role));
  return jsonb_build_object('ok', true, 'code', 'success');
end;
$$;

-- ---------------------------------------------------------------------------
-- Member lifecycle
-- ---------------------------------------------------------------------------
create or replace function public.coop_leave(p_user_id uuid, p_group_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m public.coop_members%rowtype;
begin
  select * into m from public.coop_members where group_id = p_group_id and user_id = p_user_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_a_member'); end if;
  if m.status <> 'active' then return jsonb_build_object('ok', false, 'code', 'invalid_state'); end if;
  if m.role = 'admin' then return jsonb_build_object('ok', false, 'code', 'admin_must_transfer'); end if;
  update public.coop_members set status = 'exited', role = 'member' where group_id = p_group_id and user_id = p_user_id;
  perform public.coop_audit_write(p_group_id, p_user_id, 'left', p_user_id, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'code', 'success');
end; $$;

create or replace function public.coop_set_member_status(p_actor uuid, p_group_id uuid, p_user_id uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_actor_role text; t public.coop_members%rowtype; v_new text;
begin
  if p_action not in ('suspend', 'reinstate', 'remove') then return jsonb_build_object('ok', false, 'code', 'invalid_action'); end if;
  if p_actor = p_user_id then return jsonb_build_object('ok', false, 'code', 'cannot_change_self'); end if;
  perform 1 from public.coop_groups where id = p_group_id and status = 'active' for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'group_not_active'); end if;
  select role into v_actor_role from public.coop_members where group_id = p_group_id and user_id = p_actor and status = 'active';
  if v_actor_role is null or v_actor_role not in ('admin', 'co_admin') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  select * into t from public.coop_members where group_id = p_group_id and user_id = p_user_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_a_member'); end if;
  if t.role = 'admin' then return jsonb_build_object('ok', false, 'code', 'cannot_change_admin'); end if;
  -- Only the admin may act on officers. A co-admin manages ordinary members.
  if v_actor_role = 'co_admin' and t.role <> 'member' then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  if p_action = 'suspend' then
    if t.status <> 'active' then return jsonb_build_object('ok', false, 'code', 'invalid_state'); end if; v_new := 'suspended';
  elsif p_action = 'reinstate' then
    if t.status <> 'suspended' then return jsonb_build_object('ok', false, 'code', 'invalid_state'); end if; v_new := 'active';
  else
    if t.status not in ('active', 'suspended') then return jsonb_build_object('ok', false, 'code', 'invalid_state'); end if; v_new := 'exited';
  end if;
  update public.coop_members set status = v_new, role = case when v_new = 'exited' then 'member' else role end where group_id = p_group_id and user_id = p_user_id;
  perform public.coop_audit_write(p_group_id, p_actor, 'member_' || p_action, p_user_id, jsonb_build_object('from', t.status, 'to', v_new));
  return jsonb_build_object('ok', true, 'code', 'success');
end; $$;

create or replace function public.coop_transfer_admin(p_actor uuid, p_group_id uuid, p_new_admin uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.coop_members%rowtype;
begin
  if p_actor = p_new_admin then return jsonb_build_object('ok', false, 'code', 'cannot_change_self'); end if;
  perform 1 from public.coop_groups where id = p_group_id and status = 'active' for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'group_not_active'); end if;
  if not exists (select 1 from public.coop_members where group_id = p_group_id and user_id = p_actor and status = 'active' and role = 'admin') then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  select * into t from public.coop_members where group_id = p_group_id and user_id = p_new_admin and status = 'active' for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_an_active_member'); end if;
  update public.coop_members set role = 'admin' where group_id = p_group_id and user_id = p_new_admin;
  update public.coop_members set role = 'co_admin' where group_id = p_group_id and user_id = p_actor;
  perform public.coop_audit_write(p_group_id, p_actor, 'admin_transferred', p_new_admin, jsonb_build_object('previous_role_of_new_admin', t.role));
  return jsonb_build_object('ok', true, 'code', 'success');
end; $$;

-- ---------------------------------------------------------------------------
-- Disputes
-- ---------------------------------------------------------------------------
create table if not exists public.coop_disputes (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  member_id uuid not null,
  contribution_id uuid references public.coop_contributions (id) on delete restrict,
  reason text not null check (reason in ('not_recorded', 'wrong_amount', 'duplicate', 'not_mine', 'other')),
  status text not null default 'open' check (status in ('open', 'responded', 'resolved')),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  resolved_by uuid references public.profiles (id) on delete restrict,
  resolved_at timestamptz,
  foreign key (group_id, member_id) references public.coop_members (group_id, user_id) on delete restrict
);
create index if not exists idx_coop_disputes_group on public.coop_disputes (group_id, status, created_at desc);
create index if not exists idx_coop_disputes_member on public.coop_disputes (member_id, created_at desc);

create table if not exists public.coop_dispute_messages (
  id uuid primary key default gen_random_uuid(),
  dispute_id uuid not null references public.coop_disputes (id) on delete restrict,
  author_id uuid not null references public.profiles (id) on delete restrict,
  author_role text not null,
  body text not null check (length(body) between 1 and 1000),
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_coop_dispute_messages on public.coop_dispute_messages (dispute_id, created_at);

alter table public.coop_disputes enable row level security;
alter table public.coop_dispute_messages enable row level security;
revoke all on public.coop_disputes, public.coop_dispute_messages from anon, authenticated;
grant select on public.coop_disputes, public.coop_dispute_messages to authenticated;

create or replace function public.coop_dispute_visible(p_dispute uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.coop_disputes d
    where d.id = p_dispute and (d.member_id = auth.uid() or public.coop_my_role(d.group_id) in ('admin', 'co_admin', 'fin_officer', 'auditor'))
  )
$$;
revoke all on function public.coop_dispute_visible(uuid) from public, anon;
grant execute on function public.coop_dispute_visible(uuid) to authenticated;

drop policy if exists coop_disputes_select on public.coop_disputes;
create policy coop_disputes_select on public.coop_disputes for select to authenticated
  using (member_id = auth.uid() or public.coop_my_role(group_id) in ('admin', 'co_admin', 'fin_officer', 'auditor'));
drop policy if exists coop_dispute_messages_select on public.coop_dispute_messages;
create policy coop_dispute_messages_select on public.coop_dispute_messages for select to authenticated
  using (public.coop_dispute_visible(dispute_id));

create or replace function public.coop_open_dispute(p_user_id uuid, p_group_id uuid, p_contribution uuid, p_reason text, p_body text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_body text := trim(coalesce(p_body, ''));
begin
  if length(v_body) < 3 or length(v_body) > 1000 then return jsonb_build_object('ok', false, 'code', 'invalid_message'); end if;
  if not exists (select 1 from public.coop_members where group_id = p_group_id and user_id = p_user_id and status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'not_a_member');
  end if;
  if p_contribution is not null and not exists (select 1 from public.coop_contributions where id = p_contribution and group_id = p_group_id and member_id = p_user_id) then
    return jsonb_build_object('ok', false, 'code', 'contribution_not_found');
  end if;
  if (select count(*) from public.coop_disputes where group_id = p_group_id and member_id = p_user_id and status <> 'resolved') >= 5 then
    return jsonb_build_object('ok', false, 'code', 'too_many_open');
  end if;
  insert into public.coop_disputes (group_id, member_id, contribution_id, reason) values (p_group_id, p_user_id, p_contribution, p_reason) returning id into v_id;
  insert into public.coop_dispute_messages (dispute_id, author_id, author_role, body) values (v_id, p_user_id, 'member', v_body);
  perform public.coop_audit_write(p_group_id, p_user_id, 'dispute_opened', p_user_id, jsonb_build_object('dispute_id', v_id, 'reason', p_reason));
  return jsonb_build_object('ok', true, 'code', 'success', 'dispute_id', v_id);
exception when check_violation then
  return jsonb_build_object('ok', false, 'code', 'invalid_reason');
end; $$;

create or replace function public.coop_reply_dispute(p_user_id uuid, p_dispute uuid, p_body text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d public.coop_disputes%rowtype; v_role text; v_body text := trim(coalesce(p_body, ''));
begin
  if length(v_body) < 1 or length(v_body) > 1000 then return jsonb_build_object('ok', false, 'code', 'invalid_message'); end if;
  select * into d from public.coop_disputes where id = p_dispute for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if d.status = 'resolved' then return jsonb_build_object('ok', false, 'code', 'already_resolved'); end if;
  select role into v_role from public.coop_members where group_id = d.group_id and user_id = p_user_id and status = 'active';
  if v_role is null then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  -- The member who opened it, or an officer who can act on payments. The auditor is read-only.
  if not (p_user_id = d.member_id or v_role in ('admin', 'co_admin', 'fin_officer')) then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  insert into public.coop_dispute_messages (dispute_id, author_id, author_role, body) values (p_dispute, p_user_id, case when p_user_id = d.member_id then 'member' else v_role end, v_body);
  update public.coop_disputes set status = case when p_user_id = d.member_id then 'open' else 'responded' end, updated_at = timezone('utc', now()) where id = p_dispute;
  return jsonb_build_object('ok', true, 'code', 'success', 'group_id', d.group_id, 'member_id', d.member_id);
end; $$;

create or replace function public.coop_resolve_dispute(p_user_id uuid, p_dispute uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d public.coop_disputes%rowtype; v_role text;
begin
  select * into d from public.coop_disputes where id = p_dispute for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if d.status = 'resolved' then return jsonb_build_object('ok', false, 'code', 'already_resolved'); end if;
  select role into v_role from public.coop_members where group_id = d.group_id and user_id = p_user_id and status = 'active';
  if v_role is null or not (p_user_id = d.member_id or v_role in ('admin', 'co_admin', 'fin_officer')) then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  update public.coop_disputes set status = 'resolved', resolved_by = p_user_id, resolved_at = timezone('utc', now()), updated_at = timezone('utc', now()) where id = p_dispute;
  perform public.coop_audit_write(d.group_id, p_user_id, 'dispute_resolved', d.member_id, jsonb_build_object('dispute_id', p_dispute));
  return jsonb_build_object('ok', true, 'code', 'success', 'group_id', d.group_id, 'member_id', d.member_id);
end; $$;

-- ---------------------------------------------------------------------------
-- Internal staff notes (admin app only; no app-role access)
-- ---------------------------------------------------------------------------
create table if not exists public.coop_admin_notes (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.coop_groups (id) on delete restrict,
  admin_id uuid not null references public.profiles (id) on delete restrict,
  note text not null check (length(note) between 1 and 2000),
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_coop_admin_notes on public.coop_admin_notes (group_id, created_at desc);
alter table public.coop_admin_notes enable row level security;
revoke all on public.coop_admin_notes from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Reconciliation: does every cooperative payment have exactly one matching wallet debit, and the reverse?
-- ---------------------------------------------------------------------------
create table if not exists public.coop_recon_runs (
  id uuid primary key default gen_random_uuid(),
  ran_at timestamptz not null default timezone('utc', now()),
  contributions bigint not null,
  ledger_debits bigint not null,
  contributions_total numeric(14,2) not null,
  ledger_total numeric(14,2) not null,
  missing_ledger int not null,
  mismatched int not null,
  orphaned_debits int not null,
  detail jsonb not null default '{}'::jsonb
);
alter table public.coop_recon_runs enable row level security;
revoke all on public.coop_recon_runs from anon, authenticated;

create or replace function public.coop_reconcile() returns jsonb language plpgsql security definer set search_path = public as $$
declare v_missing jsonb; v_mismatch jsonb; v_orphans jsonb; n_missing int; n_mismatch int; n_orphan int;
        n_contrib bigint; n_ledger bigint; t_contrib numeric; t_ledger numeric; v_id uuid;
begin
  -- A payment with no wallet debit behind it (money recorded but never taken).
  select count(*) into n_missing from public.coop_contributions c left join public.wallet_ledger l on l.id = c.wallet_ledger_id where l.id is null;
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_missing from (select jsonb_build_object('contribution_id', c.id, 'group_id', c.group_id, 'amount', c.amount) x
    from public.coop_contributions c left join public.wallet_ledger l on l.id = c.wallet_ledger_id where l.id is null limit 50) s;

  -- A debit that disagrees with its payment (amount, direction, owner or reference).
  select count(*) into n_mismatch from public.coop_contributions c join public.wallet_ledger l on l.id = c.wallet_ledger_id
    where l.amount <> c.amount or l.direction <> 'debit' or l.user_id <> c.member_id or l.reference is distinct from c.reference;
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_mismatch from (select jsonb_build_object('contribution_id', c.id, 'group_id', c.group_id, 'payment', c.amount, 'debit', l.amount) x
    from public.coop_contributions c join public.wallet_ledger l on l.id = c.wallet_ledger_id
    where l.amount <> c.amount or l.direction <> 'debit' or l.user_id <> c.member_id or l.reference is distinct from c.reference limit 50) s;

  -- Money taken from a wallet for a cooperative with no payment recorded (the dangerous one: members charged, nothing credited).
  select count(*) into n_orphan from public.wallet_ledger l where l.reason = 'coop_contribution' and not exists (select 1 from public.coop_contributions c where c.wallet_ledger_id = l.id);
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_orphans from (select jsonb_build_object('ledger_id', l.id, 'user_id', l.user_id, 'amount', l.amount, 'at', l.created_at) x
    from public.wallet_ledger l where l.reason = 'coop_contribution' and not exists (select 1 from public.coop_contributions c where c.wallet_ledger_id = l.id) limit 50) s;

  select count(*), coalesce(sum(amount), 0) into n_contrib, t_contrib from public.coop_contributions;
  select count(*), coalesce(sum(amount), 0) into n_ledger, t_ledger from public.wallet_ledger where reason = 'coop_contribution' and direction = 'debit';

  insert into public.coop_recon_runs (contributions, ledger_debits, contributions_total, ledger_total, missing_ledger, mismatched, orphaned_debits, detail)
  values (n_contrib, n_ledger, t_contrib, t_ledger, n_missing, n_mismatch, n_orphan, jsonb_build_object('missing', v_missing, 'mismatched', v_mismatch, 'orphans', v_orphans))
  returning id into v_id;

  return jsonb_build_object('ok', n_missing = 0 and n_mismatch = 0 and n_orphan = 0 and t_contrib = t_ledger, 'run_id', v_id,
    'contributions', n_contrib, 'ledger_debits', n_ledger, 'contributions_total', t_contrib, 'ledger_total', t_ledger,
    'missing_ledger', n_missing, 'mismatched', n_mismatch, 'orphaned_debits', n_orphan, 'detail', jsonb_build_object('missing', v_missing, 'mismatched', v_mismatch, 'orphans', v_orphans));
end; $$;

-- service_role only for every write / internal function
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('coop_audit_write','coop_create_group','coop_set_invite_code','coop_request_join','coop_decide_join','coop_set_role',
                        'coop_leave','coop_set_member_status','coop_transfer_admin','coop_open_dispute','coop_reply_dispute','coop_resolve_dispute','coop_reconcile')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;

commit;

-- ROLLBACK (manual): drop the new functions and tables in reverse order. The replaced functions keep working without the audit calls
-- only if you re-apply migrations 20261201030000 and 20261201040000.
