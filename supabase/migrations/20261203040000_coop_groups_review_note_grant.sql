-- coop_groups is column-restricted for app roles (the invite code stays hidden). The applicant must be able to read the reviewer's note.
begin;
grant select (review_note, changes_requested_at) on public.coop_groups to authenticated;
commit;
