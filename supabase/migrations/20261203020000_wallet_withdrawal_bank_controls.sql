-- Controls for the remaining money-moving holes found in the review.
--
--  A. Admin wallet adjustments: one locked, idempotent database function. Hard cap per adjustment, and a SECOND ADMIN must approve
--     anything above the approval threshold. Replaces a read-modify-write in the admin route that had no lock and no idempotency.
--  B. Marketer withdrawals: one pending request per marketer (unique index), commission users can never be claimed twice
--     (advisory-locked check), and request + items are created in ONE transaction.
--  C. Bank / identity details: every change is logged, stamped (bank_details_changed_at) and the user is notified, so a hijacked
--     session that redirects payouts is visible to the user and to staff.
--
-- Constants in admin_wallet_adjust: hard cap 1,000,000 NGN; approval threshold 50,000 NGN.

begin;

-- ===================================================================== A. wallet adjustments
create table if not exists public.wallet_adjustment_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete restrict,
  direction text not null check (direction in ('credit', 'debit')),
  amount numeric(12,2) not null check (amount > 0),
  reason text not null check (length(reason) >= 10),
  requested_by uuid not null references public.profiles (id) on delete restrict,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by uuid references public.profiles (id) on delete restrict,
  decided_at timestamptz,
  reference text not null unique,
  ledger_id uuid references public.wallet_ledger (id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_wallet_adj_status on public.wallet_adjustment_requests (status, created_at desc);
alter table public.wallet_adjustment_requests enable row level security;
revoke all on public.wallet_adjustment_requests from anon, authenticated;

create or replace function public.wallet_adjust_apply(p_actor uuid, p_user uuid, p_direction text, p_amount numeric, p_reason text, p_reference text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_before numeric(12,2); v_after numeric(12,2); v_ledger uuid;
begin
  select wallet_balance into v_before from public.profiles where id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'user_not_found'); end if;
  if p_direction = 'debit' and v_before < p_amount then return jsonb_build_object('ok', false, 'code', 'insufficient_balance', 'balance', v_before); end if;
  v_after := case when p_direction = 'credit' then v_before + p_amount else v_before - p_amount end;
  update public.profiles set wallet_balance = v_after, updated_at = timezone('utc', now()) where id = p_user;
  insert into public.wallet_ledger (user_id, direction, amount, balance_before, balance_after, reason, reference, idempotency_key, actor_type, actor_id, metadata)
  values (p_user, p_direction, p_amount, v_before, v_after, 'Admin adjustment: ' || p_reason, p_reference, 'admin_adj:' || p_reference, 'admin', p_actor,
          jsonb_build_object('admin_action', 'manual_' || p_direction, 'admin_id', p_actor, 'justification', p_reason))
  returning id into v_ledger;
  return jsonb_build_object('ok', true, 'ledger_id', v_ledger, 'balance_before', v_before, 'balance_after', v_after);
end; $$;

create or replace function public.admin_wallet_adjust(p_actor uuid, p_user uuid, p_direction text, p_amount numeric, p_reason text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ref text; v_existing public.wallet_adjustment_requests%rowtype; v_amount numeric(12,2); r jsonb; v_id uuid;
begin
  if not exists (select 1 from public.profiles where id = p_actor and role = 'admin' and status = 'active') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  if p_direction not in ('credit', 'debit') then return jsonb_build_object('ok', false, 'code', 'invalid_direction'); end if;
  if p_key is null or p_key !~ '^[A-Za-z0-9-]{8,64}$' then return jsonb_build_object('ok', false, 'code', 'invalid_key'); end if;
  if p_reason is null or length(trim(p_reason)) < 10 then return jsonb_build_object('ok', false, 'code', 'reason_too_short'); end if;
  v_amount := round(p_amount, 2);
  if v_amount is null or v_amount <= 0 then return jsonb_build_object('ok', false, 'code', 'invalid_amount'); end if;
  if v_amount > 1000000 then return jsonb_build_object('ok', false, 'code', 'over_hard_cap'); end if;
  if not exists (select 1 from public.profiles where id = p_user) then return jsonb_build_object('ok', false, 'code', 'user_not_found'); end if;

  v_ref := 'ADJ-' || upper(p_key);
  perform pg_advisory_xact_lock(hashtextextended(v_ref, 0));   -- two identical clicks run one after the other

  select * into v_existing from public.wallet_adjustment_requests where reference = v_ref;
  if found then
    if v_existing.requested_by <> p_actor or v_existing.user_id <> p_user or v_existing.amount <> v_amount or v_existing.direction <> p_direction then
      return jsonb_build_object('ok', false, 'code', 'idempotency_conflict');
    end if;
    return jsonb_build_object('ok', true, 'code', 'replayed', 'status', v_existing.status, 'request_id', v_existing.id, 'reference', v_ref);
  end if;

  if v_amount > 50000 then
    insert into public.wallet_adjustment_requests (user_id, direction, amount, reason, requested_by, reference)
    values (p_user, p_direction, v_amount, trim(p_reason), p_actor, v_ref) returning id into v_id;
    return jsonb_build_object('ok', true, 'code', 'pending_approval', 'status', 'pending', 'request_id', v_id, 'reference', v_ref);
  end if;

  r := public.wallet_adjust_apply(p_actor, p_user, p_direction, v_amount, trim(p_reason), v_ref);
  if not (r->>'ok')::boolean then return r; end if;
  insert into public.wallet_adjustment_requests (user_id, direction, amount, reason, requested_by, status, decided_by, decided_at, reference, ledger_id)
  values (p_user, p_direction, v_amount, trim(p_reason), p_actor, 'approved', p_actor, timezone('utc', now()), v_ref, (r->>'ledger_id')::uuid) returning id into v_id;
  return jsonb_build_object('ok', true, 'code', 'applied', 'status', 'approved', 'request_id', v_id, 'reference', v_ref,
                            'balance_before', r->'balance_before', 'balance_after', r->'balance_after');
end; $$;

create or replace function public.admin_wallet_adjust_decide(p_actor uuid, p_request uuid, p_decision text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare q public.wallet_adjustment_requests%rowtype; r jsonb;
begin
  if p_decision not in ('approve', 'reject') then return jsonb_build_object('ok', false, 'code', 'invalid_decision'); end if;
  if not exists (select 1 from public.profiles where id = p_actor and role = 'admin' and status = 'active') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  select * into q from public.wallet_adjustment_requests where id = p_request for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if q.status <> 'pending' then return jsonb_build_object('ok', false, 'code', 'not_pending'); end if;
  if q.requested_by = p_actor then return jsonb_build_object('ok', false, 'code', 'cannot_decide_own'); end if;

  if p_decision = 'reject' then
    update public.wallet_adjustment_requests set status = 'rejected', decided_by = p_actor, decided_at = timezone('utc', now()) where id = p_request;
    return jsonb_build_object('ok', true, 'code', 'rejected', 'user_id', q.user_id);
  end if;

  r := public.wallet_adjust_apply(p_actor, q.user_id, q.direction, q.amount, q.reason, q.reference);
  if not (r->>'ok')::boolean then return r; end if;
  update public.wallet_adjustment_requests set status = 'approved', decided_by = p_actor, decided_at = timezone('utc', now()), ledger_id = (r->>'ledger_id')::uuid where id = p_request;
  return jsonb_build_object('ok', true, 'code', 'applied', 'user_id', q.user_id, 'direction', q.direction, 'amount', q.amount, 'reference', q.reference,
                            'balance_before', r->'balance_before', 'balance_after', r->'balance_after');
end; $$;

-- ===================================================================== B. marketer withdrawals
create unique index if not exists marketer_withdrawal_one_pending_uidx on public.marketer_withdrawal_requests (marketer_id) where status = 'pending';

create or replace function public.enforce_marketer_withdrawal_item_unique()
returns trigger language plpgsql set search_path = public as $$
begin
  -- Serialise concurrent claims of the same commission user: the check below must see the other transaction's committed row.
  perform pg_advisory_xact_lock(hashtextextended('mwi:' || new.user_id::text, 0));
  if exists (
    select 1 from public.marketer_withdrawal_items i join public.marketer_withdrawal_requests r on r.id = i.withdrawal_id
    where i.user_id = new.user_id and r.status in ('pending', 'approved', 'paid') and i.withdrawal_id is distinct from new.withdrawal_id
  ) then
    raise exception 'User already included in an active marketer withdrawal';
  end if;
  return new;
end; $$;

create or replace function public.marketer_create_withdrawal(p_marketer uuid, p_user_ids uuid[], p_rate numeric, p_min_amount numeric, p_bank_name text, p_account_no text, p_account_name text, p_notes text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ids uuid[]; v_amount numeric; w record;
begin
  if not exists (select 1 from public.marketers where id = p_marketer and status = 'active') then return jsonb_build_object('ok', false, 'code', 'not_active'); end if;
  select coalesce(array_agg(distinct u), '{}') into v_ids from unnest(coalesce(p_user_ids, '{}')) u;
  v_amount := cardinality(v_ids) * p_rate;
  if cardinality(v_ids) = 0 or v_amount < p_min_amount then return jsonb_build_object('ok', false, 'code', 'below_minimum', 'available', coalesce(v_amount, 0)); end if;
  begin
    insert into public.marketer_withdrawal_requests (marketer_id, status, user_count, rate_per_user, amount, bank_name, bank_account_number, bank_account_name, notes)
    values (p_marketer, 'pending', cardinality(v_ids), p_rate, v_amount, p_bank_name, p_account_no, p_account_name, nullif(p_notes, ''))
    returning id, status, user_count, rate_per_user, amount, created_at into w;
    insert into public.marketer_withdrawal_items (withdrawal_id, user_id) select w.id, u from unnest(v_ids) u;
  exception
    when unique_violation then return jsonb_build_object('ok', false, 'code', 'already_pending');
    when raise_exception then return jsonb_build_object('ok', false, 'code', 'already_claimed');
  end;
  return jsonb_build_object('ok', true, 'code', 'success', 'id', w.id, 'status', w.status, 'user_count', w.user_count, 'rate_per_user', w.rate_per_user, 'amount', w.amount, 'created_at', w.created_at);
end; $$;

-- ===================================================================== C. bank / identity change tracking
alter table public.profiles add column if not exists bank_details_changed_at timestamptz;

create table if not exists public.profile_sensitive_changes (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  field text not null,
  old_masked text,
  new_masked text,
  changed_at timestamptz not null default timezone('utc', now())
);
create index if not exists idx_profile_changes_user on public.profile_sensitive_changes (user_id, changed_at desc);
alter table public.profile_sensitive_changes enable row level security;
revoke all on public.profile_sensitive_changes from anon, authenticated;

create or replace function public.profiles_track_sensitive_changes()
returns trigger language plpgsql security definer set search_path = public as $$
declare mask_fn text := '***'; bank_changed boolean; id_changed boolean;
begin
  bank_changed := new.bank_account is distinct from old.bank_account or new.bank_name is distinct from old.bank_name or new.bank_account_name is distinct from old.bank_account_name;
  id_changed := new.bvn is distinct from old.bvn or new.nin is distinct from old.nin;
  if bank_changed then
    new.bank_details_changed_at := timezone('utc', now());
    insert into public.profile_sensitive_changes (user_id, field, old_masked, new_masked) values
      (new.id, 'bank_account', '***' || right(coalesce(old.bank_account, ''), 4), '***' || right(coalesce(new.bank_account, ''), 4));
    insert into public.notifications (user_id, type, title, body, metadata)
    values (new.id, 'security_bank_details_changed', 'Your bank details were changed',
            'The bank account on your AjoFlow profile was changed. If you did not do this, contact support immediately.', '{}'::jsonb);
  end if;
  if id_changed then
    insert into public.profile_sensitive_changes (user_id, field, old_masked, new_masked) values (new.id, 'identity_number', mask_fn, mask_fn);
    insert into public.notifications (user_id, type, title, body, metadata)
    values (new.id, 'security_identity_changed', 'Your identity details were changed',
            'Your BVN or NIN on AjoFlow was changed. If you did not do this, contact support immediately.', '{}'::jsonb);
  end if;
  return new;
end; $$;

drop trigger if exists trg_profiles_track_sensitive_changes on public.profiles;
create trigger trg_profiles_track_sensitive_changes before update of bank_account, bank_name, bank_account_name, bvn, nin on public.profiles
  for each row execute function public.profiles_track_sensitive_changes();

-- ===================================================================== privileges
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('wallet_adjust_apply', 'admin_wallet_adjust', 'admin_wallet_adjust_decide', 'marketer_create_withdrawal', 'profiles_track_sensitive_changes')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;

commit;
