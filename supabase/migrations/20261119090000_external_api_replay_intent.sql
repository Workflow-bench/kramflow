-- PREPARED, NOT APPLIED to hosted. Apply on isolated databases only; run supabase/tests/external_api_credentials.sql afterwards (rolled back).
-- Settings 07 R1 forward migration for 20261118090000_external_api_credentials_lifecycle.sql. APPLY ORDER (fresh install and already-installed):
--   1. 20260909091742_integration_credentials.sql   (the table; already on hosted)
--   2. 20261118090000_external_api_credentials_lifecycle.sql
--   3. this file
-- A database that already has 1 and 2 needs only this file. Every statement is add-if-not-exists or create-or-replace, so it can be run twice. No existing row is rewritten, no scope changes, no control credential is created.
--
-- What it fixes. The first version decided "same request" for a repeated attempt from the MUTABLE label alone, so the same attempt asking for a different lifetime was answered as a replay of the first credential.
-- Now every create and rotate stores an immutable canonical request identity (`intent`, jsonb) written once with the row:
--   create  {"kind":"create","label":<trimmed label>,"expiresInDays":<30|90|180|365|null>}
--   rotate  {"kind":"rotate","from":<original id>,"version":<version the owner confirmed>}
-- A repeat of the same attempt replays ONLY when the stored intent is exactly equal; anything else is `conflict` and changes nothing. The newly minted retry digest is never part of the comparison and never replaces the stored one.
-- A row made by the earlier function on an isolated database has no intent; a same-attempt repeat against it is `conflict` (it cannot be proven), never a replay.
-- The credential JSON now also carries event_id, attempt_id and intent, so a client can bind an acknowledgement to the event and request it proves.
begin;

alter table integration_credentials add column if not exists intent jsonb;

-- Identity of a request is write-once: neither the attempt id nor the intent can change after the row exists.
create or replace function integration_credentials_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.scopes is distinct from array['state:read']::text[] then
      raise exception 'new credentials may only carry state:read' using errcode = '23514';
    end if;
  else
    if new.scopes is distinct from old.scopes then raise exception 'credential scopes cannot be changed' using errcode = '23514'; end if;
    if new.attempt_id is distinct from old.attempt_id or new.intent is distinct from old.intent then raise exception 'a credential request identity cannot be changed' using errcode = '23514'; end if;
  end if;
  return new;
end $$;

create or replace function integration_credential_json(c integration_credentials) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_build_object('id', c.id, 'event_id', c.event_id, 'label', c.label, 'scopes', to_jsonb(c.scopes), 'created_at', c.created_at, 'last_used_at', c.last_used_at,
    'expires_at', c.expires_at, 'revoked_at', c.revoked_at, 'version', c.version, 'rotated_from', c.rotated_from, 'replaced_by', c.replaced_by, 'attempt_id', c.attempt_id, 'intent', c.intent)
$$;

create or replace function integration_credential_create(p_event uuid, p_actor uuid, p_attempt uuid, p_label text, p_token_hash text, p_expires_in_days integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare lab text := btrim(coalesce(p_label, '')); c integration_credentials; n integer; v_intent jsonb;
begin
  if p_attempt is null or p_token_hash is null or length(p_token_hash) <> 64 then return jsonb_build_object('status', 'invalid'); end if;
  if char_length(lab) < 1 or char_length(lab) > 80 or lab ~ '[[:cntrl:]]' then return jsonb_build_object('status', 'invalid_label'); end if;
  if p_expires_in_days is not null and (p_expires_in_days < 1 or p_expires_in_days > 366) then return jsonb_build_object('status', 'invalid_expiry'); end if;
  v_intent := jsonb_build_object('kind', 'create', 'label', lab, 'expiresInDays', p_expires_in_days);
  perform pg_advisory_xact_lock(hashtextextended('integration_credentials:' || p_event::text, 0));
  select * into c from integration_credentials where event_id = p_event and attempt_id = p_attempt;
  if found then
    -- Replay only for the exact frozen intent. A different label, lifetime or kind, or a row with no stored intent, is a conflict and changes nothing.
    if c.intent is not null and c.intent = v_intent then return jsonb_build_object('status', 'replay', 'credential', integration_credential_json(c)); end if;
    return jsonb_build_object('status', 'conflict');
  end if;
  select count(*) into n from integration_credentials where event_id = p_event and revoked_at is null and (expires_at is null or expires_at > now());
  if n >= 25 then return jsonb_build_object('status', 'limit'); end if;
  insert into integration_credentials (event_id, label, token_hash, scopes, created_by, attempt_id, expires_at, intent)
    values (p_event, lab, p_token_hash, array['state:read']::text[], p_actor, p_attempt, case when p_expires_in_days is null then null else now() + make_interval(days => p_expires_in_days) end, v_intent)
    returning * into c;
  return jsonb_build_object('status', 'ok', 'credential', integration_credential_json(c));
end $$;

create or replace function integration_credential_rotate(p_event uuid, p_actor uuid, p_id uuid, p_version integer, p_attempt uuid, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o integration_credentials; r integration_credentials; v_intent jsonb;
begin
  if p_attempt is null or p_id is null or p_version is null or p_token_hash is null or length(p_token_hash) <> 64 then return jsonb_build_object('status', 'invalid'); end if;
  v_intent := jsonb_build_object('kind', 'rotate', 'from', p_id, 'version', p_version);
  select * into o from integration_credentials where id = p_id and event_id = p_event for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  select * into r from integration_credentials where event_id = p_event and attempt_id = p_attempt;
  if found then
    -- The same attempt for the same original at the same confirmed version replays; any other use of the attempt (another original, another version, a create) is a conflict.
    if r.rotated_from = p_id and r.intent is not null and r.intent = v_intent then return jsonb_build_object('status', 'replay', 'credential', integration_credential_json(r), 'previous', integration_credential_json(o)); end if;
    return jsonb_build_object('status', 'conflict');
  end if;
  if o.revoked_at is not null then return jsonb_build_object('status', 'revoked', 'credential', integration_credential_json(o)); end if;
  if o.expires_at is not null and o.expires_at <= now() then return jsonb_build_object('status', 'expired', 'credential', integration_credential_json(o)); end if;
  if o.scopes is distinct from array['state:read']::text[] then return jsonb_build_object('status', 'not_rotatable', 'credential', integration_credential_json(o)); end if;
  if o.version <> p_version then return jsonb_build_object('status', 'stale', 'credential', integration_credential_json(o)); end if;
  insert into integration_credentials (event_id, label, token_hash, scopes, created_by, attempt_id, expires_at, rotated_from, intent)
    values (p_event, o.label, p_token_hash, o.scopes, p_actor, p_attempt, o.expires_at, o.id, v_intent) returning * into r;
  update integration_credentials set revoked_at = now(), replaced_by = r.id, version = version + 1, updated_at = now() where id = o.id returning * into o;
  return jsonb_build_object('status', 'ok', 'credential', integration_credential_json(r), 'previous', integration_credential_json(o));
end $$;

revoke all on function integration_credentials_guard() from public, anon, authenticated;
revoke all on function integration_credential_json(integration_credentials) from public, anon, authenticated;
revoke all on function integration_credential_create(uuid, uuid, uuid, text, text, integer) from public, anon, authenticated;
revoke all on function integration_credential_rotate(uuid, uuid, uuid, integer, uuid, text) from public, anon, authenticated;
grant execute on function integration_credential_json(integration_credentials) to service_role;
grant execute on function integration_credential_create(uuid, uuid, uuid, text, text, integer) to service_role;
grant execute on function integration_credential_rotate(uuid, uuid, uuid, integer, uuid, text) to service_role;

commit;
