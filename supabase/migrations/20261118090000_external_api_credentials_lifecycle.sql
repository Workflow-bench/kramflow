-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/external_api_credentials.sql on an isolated database first.
-- Settings 07, External API: a minimal additive lifecycle for integration_credentials (the table already exists on hosted; this file needs only 20260909091742_integration_credentials.sql before it).
-- It does NOT depend on, and must not bundle, the unapplied Connections or Collaborators migrations. Every statement is add-if-not-exists or create-or-replace, so the file can be run twice.
-- Nothing here moves, truncates or rewrites an existing credential: legacy rows keep their scopes (including live:control), their hashes and their non-expiring behaviour, and stay revocable.
--
-- Adds
--   integration_credentials   version (compare-and-set token), expires_at (NULL = never expires; legacy rows stay NULL), attempt_id (stable client attempt identity for repeat-safe create/rotate), rotated_from / replaced_by, updated_at.
--   scopes default            now ARRAY['state:read'] only. The old default included live:control.
--   triggers                  a NEW row can never carry live:control or an unknown scope, and no update can ever change scopes (so no path broadens a credential).
--   functions (service role only, security definer, search_path pinned): integration_credential_create, _rotate, _revoke, _rename, _authenticate, _touch.
--   grants                    anon and authenticated lose every privilege on the table and on the functions. Only service_role reaches them.
--
-- Rotation is ONE transaction: the original active row is locked, checked against the version the person saw, and the replacement is inserted while the original is revoked. Either both happen or neither.
-- A same-attempt repeat is answered as a replay from the stored rows. The raw token is never stored, so a replay can say the credential exists but can NEVER return the secret again.
begin;

alter table integration_credentials add column if not exists version integer not null default 1;
alter table integration_credentials add column if not exists expires_at timestamptz;
alter table integration_credentials add column if not exists attempt_id uuid;
alter table integration_credentials add column if not exists rotated_from uuid;
alter table integration_credentials add column if not exists replaced_by uuid;
alter table integration_credentials add column if not exists updated_at timestamptz not null default now();

alter table integration_credentials alter column scopes set default array['state:read']::text[];

-- Existing rows are not rewritten or validated against the new rules (NOT VALID); every new or changed row is.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'integration_credentials_scopes_known') then
    alter table integration_credentials add constraint integration_credentials_scopes_known
      check (cardinality(scopes) >= 1 and scopes <@ array['state:read', 'live:control']::text[]) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'integration_credentials_label_len') then
    alter table integration_credentials add constraint integration_credentials_label_len
      check (char_length(btrim(label)) between 1 and 120) not valid;
  end if;
end $$;

create unique index if not exists integration_credentials_attempt_uidx on integration_credentials (event_id, attempt_id) where attempt_id is not null;
create index if not exists integration_credentials_event_active_idx on integration_credentials (event_id) where revoked_at is null;

-- A new credential is read-only. A credential's abilities never change after it exists.
create or replace function integration_credentials_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.scopes is distinct from array['state:read']::text[] then
      raise exception 'new credentials may only carry state:read' using errcode = '23514';
    end if;
  elsif new.scopes is distinct from old.scopes then
    raise exception 'credential scopes cannot be changed' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists integration_credentials_guard_trg on integration_credentials;
create trigger integration_credentials_guard_trg before insert or update on integration_credentials for each row execute function integration_credentials_guard();

create or replace function integration_credential_json(c integration_credentials) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_build_object('id', c.id, 'label', c.label, 'scopes', to_jsonb(c.scopes), 'created_at', c.created_at, 'last_used_at', c.last_used_at,
    'expires_at', c.expires_at, 'revoked_at', c.revoked_at, 'version', c.version, 'rotated_from', c.rotated_from, 'replaced_by', c.replaced_by)
$$;

-- p_expires_in_days: NULL = no expiry (an explicit choice, shown as such); otherwise 1..366 days counted by THIS database's clock.
create or replace function integration_credential_create(p_event uuid, p_actor uuid, p_attempt uuid, p_label text, p_token_hash text, p_expires_in_days integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare lab text := btrim(coalesce(p_label, '')); c integration_credentials; n integer;
begin
  if p_attempt is null or p_token_hash is null or length(p_token_hash) <> 64 then return jsonb_build_object('status', 'invalid'); end if;
  if char_length(lab) < 1 or char_length(lab) > 80 or lab ~ '[[:cntrl:]]' then return jsonb_build_object('status', 'invalid_label'); end if;
  if p_expires_in_days is not null and (p_expires_in_days < 1 or p_expires_in_days > 366) then return jsonb_build_object('status', 'invalid_expiry'); end if;
  -- Serialise attempts for this event so a replay and a first call cannot race past each other.
  perform pg_advisory_xact_lock(hashtextextended('integration_credentials:' || p_event::text, 0));
  select * into c from integration_credentials where event_id = p_event and attempt_id = p_attempt;
  if found then
    if c.rotated_from is null and c.label = lab and c.scopes = array['state:read']::text[] then return jsonb_build_object('status', 'replay', 'credential', integration_credential_json(c)); end if;
    return jsonb_build_object('status', 'conflict');
  end if;
  select count(*) into n from integration_credentials where event_id = p_event and revoked_at is null and (expires_at is null or expires_at > now());
  if n >= 25 then return jsonb_build_object('status', 'limit'); end if;
  insert into integration_credentials (event_id, label, token_hash, scopes, created_by, attempt_id, expires_at)
    values (p_event, lab, p_token_hash, array['state:read']::text[], p_actor, p_attempt, case when p_expires_in_days is null then null else now() + make_interval(days => p_expires_in_days) end)
    returning * into c;
  return jsonb_build_object('status', 'ok', 'credential', integration_credential_json(c));
end $$;

create or replace function integration_credential_rotate(p_event uuid, p_actor uuid, p_id uuid, p_version integer, p_attempt uuid, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o integration_credentials; r integration_credentials;
begin
  if p_attempt is null or p_id is null or p_token_hash is null or length(p_token_hash) <> 64 then return jsonb_build_object('status', 'invalid'); end if;
  select * into o from integration_credentials where id = p_id and event_id = p_event for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  -- Same attempt, already done: a replay. It can describe the replacement; it cannot return its secret.
  select * into r from integration_credentials where event_id = p_event and attempt_id = p_attempt;
  if found then
    if r.rotated_from = p_id then return jsonb_build_object('status', 'replay', 'credential', integration_credential_json(r), 'previous', integration_credential_json(o)); end if;
    return jsonb_build_object('status', 'conflict');
  end if;
  if o.revoked_at is not null then return jsonb_build_object('status', 'revoked', 'credential', integration_credential_json(o)); end if;
  if o.expires_at is not null and o.expires_at <= now() then return jsonb_build_object('status', 'expired', 'credential', integration_credential_json(o)); end if;
  if o.scopes is distinct from array['state:read']::text[] then return jsonb_build_object('status', 'not_rotatable', 'credential', integration_credential_json(o)); end if;
  if o.version <> p_version then return jsonb_build_object('status', 'stale', 'credential', integration_credential_json(o)); end if;
  insert into integration_credentials (event_id, label, token_hash, scopes, created_by, attempt_id, expires_at, rotated_from)
    values (p_event, o.label, p_token_hash, o.scopes, p_actor, p_attempt, o.expires_at, o.id) returning * into r;
  update integration_credentials set revoked_at = now(), replaced_by = r.id, version = version + 1, updated_at = now() where id = o.id returning * into o;
  return jsonb_build_object('status', 'ok', 'credential', integration_credential_json(r), 'previous', integration_credential_json(o));
end $$;

create or replace function integration_credential_revoke(p_event uuid, p_id uuid, p_version integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o integration_credentials;
begin
  select * into o from integration_credentials where id = p_id and event_id = p_event for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if o.revoked_at is not null then return jsonb_build_object('status', 'already_revoked', 'credential', integration_credential_json(o)); end if;
  if o.version <> p_version then return jsonb_build_object('status', 'stale', 'credential', integration_credential_json(o)); end if;
  update integration_credentials set revoked_at = now(), version = version + 1, updated_at = now() where id = o.id returning * into o;
  return jsonb_build_object('status', 'ok', 'credential', integration_credential_json(o));
end $$;

create or replace function integration_credential_rename(p_event uuid, p_id uuid, p_version integer, p_label text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare lab text := btrim(coalesce(p_label, '')); o integration_credentials;
begin
  if char_length(lab) < 1 or char_length(lab) > 80 or lab ~ '[[:cntrl:]]' then return jsonb_build_object('status', 'invalid_label'); end if;
  select * into o from integration_credentials where id = p_id and event_id = p_event for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if o.revoked_at is not null then return jsonb_build_object('status', 'revoked', 'credential', integration_credential_json(o)); end if;
  if o.version <> p_version then return jsonb_build_object('status', 'stale', 'credential', integration_credential_json(o)); end if;
  update integration_credentials set label = lab, version = version + 1, updated_at = now() where id = o.id returning * into o;
  return jsonb_build_object('status', 'ok', 'credential', integration_credential_json(o));
end $$;

-- Authentication on the DATABASE clock: revoked and expired keys, a wrong event and a missing scope all answer the same 'denied'.
create or replace function integration_credential_authenticate(p_hash text, p_event uuid, p_scope text)
returns jsonb language plpgsql security definer stable set search_path = public as $$
declare c integration_credentials;
begin
  if p_hash is null or length(p_hash) <> 64 then return jsonb_build_object('status', 'denied'); end if;
  select * into c from integration_credentials where token_hash = p_hash;
  if not found or c.event_id is distinct from p_event or c.revoked_at is not null or (c.expires_at is not null and c.expires_at <= now()) or not (p_scope = any (c.scopes)) then
    return jsonb_build_object('status', 'denied');
  end if;
  return jsonb_build_object('status', 'ok', 'id', c.id, 'event_id', c.event_id, 'label', c.label);
end $$;

-- Bounded best-effort use metadata: at most one write per credential per minute.
create or replace function integration_credential_touch(p_id uuid) returns void
language sql security definer set search_path = public as $$
  update integration_credentials set last_used_at = now() where id = p_id and (last_used_at is null or last_used_at < now() - interval '60 seconds')
$$;

revoke all on table integration_credentials from public, anon, authenticated;
grant select, insert, update, delete on table integration_credentials to service_role;
revoke all on function integration_credentials_guard() from public, anon, authenticated;
revoke all on function integration_credential_json(integration_credentials) from public, anon, authenticated;
revoke all on function integration_credential_create(uuid, uuid, uuid, text, text, integer) from public, anon, authenticated;
revoke all on function integration_credential_rotate(uuid, uuid, uuid, integer, uuid, text) from public, anon, authenticated;
revoke all on function integration_credential_revoke(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function integration_credential_rename(uuid, uuid, integer, text) from public, anon, authenticated;
revoke all on function integration_credential_authenticate(text, uuid, text) from public, anon, authenticated;
revoke all on function integration_credential_touch(uuid) from public, anon, authenticated;
grant execute on function integration_credential_json(integration_credentials) to service_role;
grant execute on function integration_credential_create(uuid, uuid, uuid, text, text, integer) to service_role;
grant execute on function integration_credential_rotate(uuid, uuid, uuid, integer, uuid, text) to service_role;
grant execute on function integration_credential_revoke(uuid, uuid, integer) to service_role;
grant execute on function integration_credential_rename(uuid, uuid, integer, text) to service_role;
grant execute on function integration_credential_authenticate(text, uuid, text) to service_role;
grant execute on function integration_credential_touch(uuid) to service_role;

commit;
