-- Cooperative registration documents + a 'rejected' review outcome.
--
-- * coop_documents: the certificate and bye-laws uploaded at registration (service_role only; no direct user access)
-- * private storage bucket 'coop-documents' (no public URL; staff read through short-lived signed URLs)
-- * coop_groups.status gains 'rejected', with a rejection_reason shown to the applicant
-- * registration numbers are unique among non-rejected cooperatives (a rejected/fake application cannot block the real one)
-- Additive. coop_create_group is replaced with the same signature.

begin;

alter table public.coop_groups drop constraint if exists coop_groups_status_check;
alter table public.coop_groups
  add constraint coop_groups_status_check check (status in ('pending', 'active', 'frozen', 'closed', 'rejected'));
alter table public.coop_groups add column if not exists rejection_reason text;

alter table public.coop_groups drop constraint if exists coop_groups_registration_no_key;
create unique index if not exists coop_groups_registration_no_live_uidx
  on public.coop_groups (registration_no) where status <> 'rejected';

create table if not exists public.coop_documents (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.coop_groups (id) on delete restrict,
  kind text not null check (kind in ('certificate', 'bye_laws')),
  storage_path text not null unique,
  mime text not null check (mime in ('image/jpeg', 'image/png', 'application/pdf')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 5242880),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid not null references public.profiles (id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  unique (group_id, kind)
);

alter table public.coop_documents enable row level security;
revoke all on public.coop_documents from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('coop-documents', 'coop-documents', false, 5242880, '{image/jpeg,image/png,application/pdf}')
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = '{image/jpeg,image/png,application/pdf}';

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

  return jsonb_build_object('ok', true, 'code', 'success', 'group_id', v_group_id);
end;
$$;



revoke execute on function public.coop_create_group(uuid, text, text, text, text, numeric, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.coop_create_group(uuid, text, text, text, text, numeric, text, text, text, text, text, text) to service_role;

commit;

-- ROLLBACK (manual, only if nothing relies on it):
--   drop table public.coop_documents;
--   drop index public.coop_groups_registration_no_live_uidx;
--   alter table public.coop_groups add constraint coop_groups_registration_no_key unique (registration_no);
--   alter table public.coop_groups drop constraint coop_groups_status_check;
--   alter table public.coop_groups add constraint coop_groups_status_check check (status in ('pending','active','frozen','closed'));
