-- ============================================================================
-- Settings 04 (Collaborators), correction round R1: forward corrective migration for 20261113090000_collaborators_membership_safety.sql.
--
-- APPLY ORDER (installed QA databases and fresh installs alike): 20261113090000 first, then THIS file. The earlier file is NOT edited (it is already installed on the QA stacks and its checksum must not change);
-- this file replaces two of its functions with create-or-replace, so the CANONICAL definition of collab_invite and collab_grant_scope is the one below. A database that has only 20261113090000 has the older,
-- weaker definitions until this file runs. Hosted has neither file yet: apply both, in this order, in one maintenance step.
--
--   1. collab_invite: a repeat invitation could create a redundant pending row for a recipient who had become an ACCEPTED member while the invitation waited on the pending row's lock (observed on real Postgres:
--      accept commits while the repeat invitation waits, then the invitation inserts a second, pending row for the same event and address). The accepted-member check is now repeated AFTER the blocking
--      lookup, immediately before the insert. Under READ COMMITTED that statement sees the committed accept, so the invitation answers 'already_member'. No sleep and no unprotected route read is involved.
--        Why this ordering is enough: an invitation that finds a pending row locks it (an accept then waits and finds a replaced token, or the invitation finds no pending row after the accept commits and re-checks);
--        an invitation that finds no pending row has nothing for an accept to target, and a concurrent second invitation is stopped by the partial unique index on (event, address) where status = 'pending'.
--   2. collab_grant_scope: a collision on (event, member, preset, scope) was always answered 'exists' even when the stored grant had a DIFFERENT narrowing. It now compares the stored abilities with the requested ones
--      (null = the full preset is different from [] = no abilities, and from any subset; order and repeats do not matter). Identical: 'exists' with the stored grant. Different: 'conflict' with the stored grant,
--      nothing changed. A fresh grant is returned with the abilities AS STORED, so a caller can prove what was written.
--
-- Additive and idempotent: create-or-replace of two functions, no table, column or row is touched. Execute rights are re-asserted (service role only).
-- ============================================================================
begin;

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
    -- The lookup above may have WAITED on a pending row that an accept then committed (the row is no longer pending, so it was not found). Decide again, now, from what is committed.
    if exists (select 1 from event_collaborators where event_id = p_event_id and status = 'accepted' and lower(invited_email) = e) then
      return jsonb_build_object('status', 'already_member');
    end if;
    begin
      insert into event_collaborators (event_id, user_id, role, invited_email, status, invite_token, invited_by, invite_expires_at)
        values (p_event_id, null, p_role, e, 'pending', p_token, p_by, p_expires) returning * into r;
    exception when unique_violation then
      return jsonb_build_object('status', 'concurrent');
    end;
  end if;
  return jsonb_build_object('status', case when replaced then 'replaced' else 'created' end, 'row', to_jsonb(r) - 'invite_token');
end; $$;

create or replace function collab_grant_scope(p_event_id uuid, p_user_id uuid, p_preset text, p_kind text, p_scope_id text, p_only text[], p_by uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m event_collaborators%rowtype; ok boolean := false; gid uuid; stored text[]; same boolean;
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
    execute 'insert into event_member_scopes (event_id, user_id, role_preset, scope_kind, scope_id, only_capabilities, created_by_user_id) values ($1,$2,$3,$4,$5,$6,$7) returning id, only_capabilities'
      into gid, stored using p_event_id, p_user_id, p_preset, p_kind, p_scope_id, p_only, p_by;
  exception when unique_violation then
    execute 'select id, only_capabilities from event_member_scopes where event_id = $1 and user_id = $2 and role_preset = $3 and scope_kind = $4 and scope_id = $5'
      into gid, stored using p_event_id, p_user_id, p_preset, p_kind, p_scope_id;
    -- null (the full preset), [] (no abilities) and any subset are three different grants; order and repeats do not matter.
    same := (case when stored is null then null else coalesce((select array_agg(distinct v order by v) from unnest(stored) v), '{}'::text[]) end)
            is not distinct from
            (case when p_only is null then null else coalesce((select array_agg(distinct v order by v) from unnest(p_only) v), '{}'::text[]) end);
    return jsonb_build_object('status', case when same then 'exists' else 'conflict' end, 'id', gid, 'only', to_jsonb(stored));
  end;
  return jsonb_build_object('status', 'granted', 'id', gid, 'only', to_jsonb(stored));
end; $$;

revoke all on function collab_invite(uuid, text, text, text, timestamptz, uuid) from public, anon, authenticated;
revoke all on function collab_grant_scope(uuid, uuid, text, text, text, text[], uuid) from public, anon, authenticated;
grant execute on function collab_invite(uuid, text, text, text, timestamptz, uuid) to service_role;
grant execute on function collab_grant_scope(uuid, uuid, text, text, text, text[], uuid) to service_role;

commit;
