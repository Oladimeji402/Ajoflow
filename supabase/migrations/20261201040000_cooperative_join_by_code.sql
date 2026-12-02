-- Join a cooperative with an invite code; officers approve; admin assigns roles.
--
-- All functions are service_role only. The API passes the signed-in user's id as the actor, and each function
-- re-checks the actor's role in the database, so permissions hold even if an API route has a bug.
--
-- Design notes
--  * One invite code per cooperative (8 chars, no look-alike characters). Regenerating revokes the old one.
--  * Looking a code up, or using it, gives the same answer for wrong / expired / not-yet-verified: no enumeration.
--  * A join request is a coop_members row with status 'pending'. It confers NO access (RLS needs status 'active').
--  * Approve/decline is a compare-and-set on status 'pending', and member numbers are assigned under a group row lock.
--  * Role changes: admin only, never on yourself, never to or from 'admin' (admin transfer is a separate, deliberate flow).
--  * A user may have at most 5 pending requests at once (anti-spam). A suspended member cannot re-request.

begin;

alter table public.coop_groups add column if not exists invite_code text;
alter table public.coop_groups add column if not exists invite_expires_at timestamptz;
create unique index if not exists coop_groups_invite_code_uidx on public.coop_groups (invite_code) where invite_code is not null;
alter table public.coop_groups drop constraint if exists coop_groups_invite_code_format;
alter table public.coop_groups add constraint coop_groups_invite_code_format check (invite_code is null or invite_code ~ '^[A-HJ-NP-Z2-9]{8}$');

-- ---------------------------------------------------------------------------
-- Officers set / rotate the invite code (the caller supplies a random code).
-- ---------------------------------------------------------------------------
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

  return jsonb_build_object('ok', true, 'code', 'success');
end;
$$;

-- ---------------------------------------------------------------------------
-- Look up a code: minimal public-safe preview. Same answer for any failure.
-- ---------------------------------------------------------------------------
create or replace function public.coop_lookup_invite(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  g public.coop_groups%rowtype;
  v_members int;
  v_lead text;
begin
  select * into g
  from public.coop_groups
  where invite_code = upper(trim(coalesce(p_code, '')))
    and status = 'active'
    and invite_expires_at > timezone('utc', now());

  if not found then
    return jsonb_build_object('ok', false, 'code', 'invalid_code');
  end if;

  select count(*) into v_members from public.coop_members where group_id = g.id and status = 'active';
  select display_name into v_lead from public.coop_members where group_id = g.id and role = 'admin' and status = 'active' order by joined_at limit 1;

  return jsonb_build_object(
    'ok', true, 'code', 'success',
    'group_id', g.id, 'name', g.name, 'state', g.state,
    'plan_name', g.plan_name, 'plan_amount', g.plan_amount, 'plan_frequency', g.plan_frequency, 'due_day', g.due_day,
    'member_count', v_members, 'led_by', v_lead
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Request to join (creates a pending membership; grants nothing).
-- ---------------------------------------------------------------------------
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

  return jsonb_build_object('ok', true, 'code', 'success', 'group_id', g.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Approve or decline a pending request. Admin or co-admin only.
-- ---------------------------------------------------------------------------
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
  return jsonb_build_object('ok', true, 'code', 'success');
end;
$$;

-- ---------------------------------------------------------------------------
-- Assign a role to an active member. Admin only; never yourself; never to/from 'admin'.
-- ---------------------------------------------------------------------------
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
  return jsonb_build_object('ok', true, 'code', 'success');
end;
$$;

-- service_role only; never rely on default privileges.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('coop_set_invite_code', 'coop_lookup_invite', 'coop_request_join', 'coop_decide_join', 'coop_set_role')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;

commit;

-- ROLLBACK (manual): drop function public.coop_set_role(uuid,uuid,uuid,text); drop function public.coop_decide_join(uuid,uuid,uuid,text);
--   drop function public.coop_request_join(uuid,text,text); drop function public.coop_lookup_invite(text);
--   drop function public.coop_set_invite_code(uuid,uuid,text); alter table public.coop_groups drop column invite_code, drop column invite_expires_at;
