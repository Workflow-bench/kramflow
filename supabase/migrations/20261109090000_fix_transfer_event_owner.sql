-- ============================================================================
-- Forward repair: transfer_event_owner() inserted the previous owner into event_collaborators without the
-- NOT NULL invited_email, so every call failed and rolled back. 20261029090000_planning_foundation.sql is corrected
-- for fresh databases; a database that already ran the earlier text keeps the broken function until this runs.
--
-- PREPARED, NOT APPLIED. Idempotent (create or replace), same signature, same grants. No table or data change.
-- The previous owner's email comes from auth.users. If it is missing or blank the function returns
-- {"status":"owner_email_unavailable"} and writes nothing. No placeholder, invited_email stays NOT NULL.
-- ============================================================================
begin;

create or replace function transfer_event_owner(p_event_id uuid, p_from uuid, p_to uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  cur uuid;
  from_email text;
begin
  select owner_id into cur from events where id = p_event_id for update;
  if cur is null then return jsonb_build_object('status', 'not_found'); end if;
  if cur <> p_from then return jsonb_build_object('status', 'not_owner'); end if;
  if p_to = p_from then return jsonb_build_object('status', 'same'); end if;
  if not exists (select 1 from event_collaborators where event_id = p_event_id and user_id = p_to and status = 'accepted') then
    return jsonb_build_object('status', 'target_not_member');
  end if;
  -- event_collaborators.invited_email is NOT NULL and is checked before ON CONFLICT can apply, so the old owner's
  -- email must come from the identity source (auth.users). Without one nothing is written: no placeholder, no null.
  select nullif(btrim(email), '') into from_email from auth.users where id = p_from;
  if from_email is null then return jsonb_build_object('status', 'owner_email_unavailable'); end if;
  update events set owner_id = p_to where id = p_event_id;
  delete from event_collaborators where event_id = p_event_id and user_id = p_to;
  insert into event_collaborators (event_id, user_id, role, status, accepted_at, invited_email)
    values (p_event_id, p_from, 'editor', 'accepted', now(), from_email)
    on conflict (event_id, user_id) do update set role = 'editor', status = 'accepted';
  return jsonb_build_object('status', 'transferred');
end;
$$;
revoke all on function transfer_event_owner(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function transfer_event_owner(uuid, uuid, uuid) to service_role;

commit;
