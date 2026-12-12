-- ============================================================================
-- Settings 04 (Collaborators): fenced membership changes.
--
--   * event_collaborators.version (default 1): the baseline a role change, a resend, a revoke or a removal is made from. A change against an older version is refused ('conflict').
--   * Every function locks the ONE collaborator row (FOR UPDATE, or FOR SHARE for a scope grant) and decides inside the lock, so these races are serialised by the database, not by a browser check:
--       accept versus revoke, accept versus resend (the old token no longer finds a row), role change versus removal, two owners editing the same row, a scope grant versus removal.
--   * collab_remove deletes the member's scoped grants in the SAME transaction. collab_accept deletes any scoped grant left over for that (event, user) before the member starts, so a new invitation
--     can never silently restore an old right.
--   * collab_grant_scope refuses non-members, the owner, foreign or non-existent targets and the unsupported organization scope.
--
-- Additive and idempotent: one new column and six functions. No row is rewritten (existing rows get version 1 by the column default). Execute rights are the service role only (the app's routes).
-- Tokens are never returned by these functions except where the caller passed them in; the route decides what is sent to the browser.
-- ============================================================================
begin;

alter table event_collaborators add column if not exists version integer not null default 1;

create or replace function collab_invite(p_event_id uuid, p_email text, p_role text, p_token text, p_expires timestamptz, p_by uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r event_collaborators%rowtype; replaced boolean := false; e text := lower(btrim(p_email));
begin
  if p_role not in ('editor', 'viewer') then return jsonb_build_object('status', 'bad_role'); end if;
  if exists (select 1 from event_collaborators where event_id = p_event_id and status = 'accepted' and lower(invited_email) = e) then
    return jsonb_build_object('status', 'already_member');
  end if;
  select * into r from event_collaborators where event_id = p_event_id and status = 'pending' and lower(invited_email) = e for update;
  if found then
    update event_collaborators set role = p_role, invite_token = p_token, invite_expires_at = p_expires, invited_by = p_by, version = version + 1 where id = r.id returning * into r;
    replaced := true;
  else
    begin
      insert into event_collaborators (event_id, user_id, role, invited_email, status, invite_token, invited_by, invite_expires_at)
        values (p_event_id, null, p_role, e, 'pending', p_token, p_by, p_expires) returning * into r;
    exception when unique_violation then
      -- a concurrent invitation to the same address won: refuse rather than guess which token is live
      return jsonb_build_object('status', 'concurrent');
    end;
  end if;
  return jsonb_build_object('status', case when replaced then 'replaced' else 'created' end, 'row', to_jsonb(r) - 'invite_token');
end; $$;

create or replace function collab_resend(p_event_id uuid, p_id uuid, p_expected_version integer, p_token text, p_expires timestamptz)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r event_collaborators%rowtype;
begin
  select * into r from event_collaborators where id = p_id and event_id = p_event_id for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if r.status <> 'pending' then return jsonb_build_object('status', 'not_pending', 'row', to_jsonb(r) - 'invite_token'); end if;
  if r.version <> p_expected_version then return jsonb_build_object('status', 'conflict', 'row', to_jsonb(r) - 'invite_token'); end if;
  update event_collaborators set invite_token = p_token, invite_expires_at = p_expires, version = version + 1 where id = r.id returning * into r;
  return jsonb_build_object('status', 'resent', 'row', to_jsonb(r) - 'invite_token');
end; $$;

create or replace function collab_change_role(p_event_id uuid, p_id uuid, p_expected_version integer, p_role text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r event_collaborators%rowtype;
begin
  if p_role not in ('editor', 'viewer') then return jsonb_build_object('status', 'bad_role'); end if;
  select * into r from event_collaborators where id = p_id and event_id = p_event_id for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if r.status <> 'accepted' then return jsonb_build_object('status', 'not_accepted', 'row', to_jsonb(r) - 'invite_token'); end if;
  if r.version <> p_expected_version then return jsonb_build_object('status', 'conflict', 'row', to_jsonb(r) - 'invite_token'); end if;
  if r.role = p_role then return jsonb_build_object('status', 'unchanged', 'row', to_jsonb(r) - 'invite_token'); end if;
  update event_collaborators set role = p_role, version = version + 1 where id = r.id returning * into r;
  return jsonb_build_object('status', 'changed', 'row', to_jsonb(r) - 'invite_token');
end; $$;

create or replace function collab_remove(p_event_id uuid, p_id uuid, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r event_collaborators%rowtype; n integer := 0;
begin
  select * into r from event_collaborators where id = p_id and event_id = p_event_id for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if r.version <> p_expected_version then return jsonb_build_object('status', 'conflict', 'row', to_jsonb(r) - 'invite_token'); end if;
  delete from event_collaborators where id = r.id;
  if r.status = 'accepted' and r.user_id is not null and to_regclass('public.event_member_scopes') is not null then
    execute 'delete from event_member_scopes where event_id = $1 and user_id = $2' using p_event_id, r.user_id;
    get diagnostics n = row_count;
  end if;
  return jsonb_build_object('status', 'removed', 'was', r.status, 'scopes_removed', n, 'row', to_jsonb(r) - 'invite_token');
end; $$;

create or replace function collab_accept(p_token text, p_user_id uuid, p_email text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r event_collaborators%rowtype; n integer := 0;
begin
  select * into r from event_collaborators where invite_token = p_token for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if r.status = 'accepted' then return jsonb_build_object('status', 'already_accepted'); end if;
  if r.invite_expires_at is not null and r.invite_expires_at <= now() then return jsonb_build_object('status', 'expired'); end if;
  if lower(r.invited_email) <> lower(btrim(p_email)) then return jsonb_build_object('status', 'wrong_account', 'invited_email', r.invited_email); end if;
  if exists (select 1 from event_collaborators where event_id = r.event_id and user_id = p_user_id) then return jsonb_build_object('status', 'already_member'); end if;
  update event_collaborators set user_id = p_user_id, status = 'accepted', accepted_at = now(), version = version + 1 where id = r.id returning * into r;
  if to_regclass('public.event_member_scopes') is not null then
    execute 'delete from event_member_scopes where event_id = $1 and user_id = $2' using r.event_id, p_user_id;
    get diagnostics n = row_count;
  end if;
  return jsonb_build_object('status', 'accepted', 'event_id', r.event_id, 'stale_scopes_removed', n);
end; $$;

-- A scoped grant for ONE accepted member. The member row is locked FOR SHARE, so a concurrent removal (FOR UPDATE) waits for the grant or the grant waits for the removal, and a grant can never outlive its member.
create or replace function collab_grant_scope(p_event_id uuid, p_user_id uuid, p_preset text, p_kind text, p_scope_id text, p_only text[], p_by uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m event_collaborators%rowtype; ok boolean := false; gid uuid;
begin
  if p_kind = 'organization' then return jsonb_build_object('status', 'unsupported_scope'); end if;
  if exists (select 1 from events where id = p_event_id and owner_id = p_user_id) then return jsonb_build_object('status', 'owner'); end if;
  select * into m from event_collaborators where event_id = p_event_id and user_id = p_user_id and status = 'accepted' for share;
  if not found then return jsonb_build_object('status', 'not_member'); end if;
  if to_regclass('public.event_member_scopes') is null then return jsonb_build_object('status', 'disabled'); end if;
  if p_kind = 'event' then ok := p_scope_id = p_event_id::text;
  elsif p_kind = 'show' then ok := exists (select 1 from sessions where id = p_scope_id and event_id = p_event_id);
  elsif p_kind = 'department' then
    if to_regclass('public.requirements') is null then return jsonb_build_object('status', 'target_unverifiable'); end if;
    execute 'select exists (select 1 from requirements where event_id = $1 and department = $2 and removed_at is null)' into ok using p_event_id, p_scope_id;
  end if;
  if not ok then return jsonb_build_object('status', 'bad_target'); end if;
  begin
    execute 'insert into event_member_scopes (event_id, user_id, role_preset, scope_kind, scope_id, only_capabilities, created_by_user_id) values ($1,$2,$3,$4,$5,$6,$7) returning id'
      into gid using p_event_id, p_user_id, p_preset, p_kind, p_scope_id, p_only, p_by;
  exception when unique_violation then
    return jsonb_build_object('status', 'exists');
  end;
  return jsonb_build_object('status', 'granted', 'id', gid);
end; $$;

revoke all on function collab_invite(uuid, text, text, text, timestamptz, uuid) from public, anon, authenticated;
revoke all on function collab_resend(uuid, uuid, integer, text, timestamptz) from public, anon, authenticated;
revoke all on function collab_change_role(uuid, uuid, integer, text) from public, anon, authenticated;
revoke all on function collab_remove(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function collab_accept(text, uuid, text) from public, anon, authenticated;
revoke all on function collab_grant_scope(uuid, uuid, text, text, text, text[], uuid) from public, anon, authenticated;
grant execute on function collab_invite(uuid, text, text, text, timestamptz, uuid) to service_role;
grant execute on function collab_resend(uuid, uuid, integer, text, timestamptz) to service_role;
grant execute on function collab_change_role(uuid, uuid, integer, text) to service_role;
grant execute on function collab_remove(uuid, uuid, integer) to service_role;
grant execute on function collab_accept(text, uuid, text) to service_role;
grant execute on function collab_grant_scope(uuid, uuid, text, text, text, text[], uuid) to service_role;

commit;
