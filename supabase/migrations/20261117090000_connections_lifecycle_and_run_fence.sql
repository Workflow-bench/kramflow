-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/connections_run_fence.sql on an isolated database first.
-- Settings 06, Connections: management lifecycle, setup-test evidence and a cross-process fence for sync runs.
--
-- Dependency chain on a database that has the base schema only (the hosted shape, where none of the four integration tables exists):
--   1. 20261112090000_settings_enablement_prereqs.sql  (provides has_event_edit_access(), the only thing p2_integrations needs from planning_foundation; planning_foundation is NOT applied wholesale)
--   2. 20261106090000_p2_integrations.sql              (integration_destinations, integration_connectors, integration_sync_state, webhook_deliveries; created DISABLED, service-role writes only)
--   3. this file
-- A database that already has 1 and 2 needs only this file. Nothing here moves, truncates or rewrites existing rows. Every statement is add-if-not-exists or create-or-replace, so the file can be run twice.
--
-- What it adds
--   integration_connectors   revision (compare-and-set token), archived_at/archived_by (Archive keeps the connector, its copied records and history), updated_at.
--   integration_sync_state   version (state compare-and-set), run_id + lease_until (a BOUNDED lease for the one run that may commit), committed_at, config_revision.
--   integration_setup_tests  server-held evidence that a setup (identified by a hash of its config, computed here) was tested against the approved source for this event.
--   functions (service role only, security definer, search_path pinned): connector_record_setup_test, connector_create, connector_update, connector_set_enabled, connector_set_archived,
--             connector_run_begin, connector_run_commit, connector_run_abort, connector_test_status.
--
-- The run fence in plain words. A sync reads the state, talks to the source (no transaction is held open during that), then commits. connector_run_begin takes a lease under a row lock; a second run while the
-- lease is live is refused ('busy'). connector_run_commit only succeeds for the run that holds the lease, at the state version it started from, for the same connector revision, and only while the connector is enabled and
-- not archived; otherwise it changes nothing and says why. A delayed old run can therefore never replace a newer state, checkpoint or health, and a configuration change, pause or archive makes any run in flight
-- unable to commit (it is NOT cancelled: its source request may still finish, its result is simply not stored).
begin;

alter table integration_connectors add column if not exists revision integer not null default 1;
alter table integration_connectors add column if not exists archived_at timestamptz;
alter table integration_connectors add column if not exists archived_by uuid;
alter table integration_connectors add column if not exists updated_at timestamptz not null default now();

alter table integration_sync_state add column if not exists version integer not null default 0;
alter table integration_sync_state add column if not exists run_id uuid;
alter table integration_sync_state add column if not exists lease_until timestamptz;
alter table integration_sync_state add column if not exists committed_at timestamptz;
alter table integration_sync_state add column if not exists config_revision integer;

create table if not exists integration_setup_tests (
  event_id uuid not null references events(id) on delete cascade,
  config_hash text not null check (length(config_hash) = 64),
  tested_by uuid,
  tested_at timestamptz not null default now(),
  records integer not null check (records >= 0),
  has_more boolean not null default false,
  primary key (event_id, config_hash)
);
alter table integration_setup_tests enable row level security;
revoke all on integration_setup_tests from anon, authenticated;

create or replace function integration_config_hash(p_config jsonb)
returns text language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(p_config::text, 'utf8')), 'hex');
$$;

-- A successful dry run for THIS event and THIS setup. The hash is computed here from the setup itself, so a client cannot claim a test for a setup it did not run.
create or replace function connector_record_setup_test(p_event uuid, p_config jsonb, p_user uuid, p_records integer, p_has_more boolean)
returns text language plpgsql security definer set search_path = public as $$
declare h text := integration_config_hash(p_config);
begin
  insert into integration_setup_tests(event_id, config_hash, tested_by, tested_at, records, has_more)
  values (p_event, h, p_user, now(), greatest(p_records, 0), coalesce(p_has_more, false))
  on conflict (event_id, config_hash) do update set tested_by = excluded.tested_by, tested_at = now(), records = excluded.records, has_more = excluded.has_more;
  return h;
end $$;

-- Create with a stable client id. The same id with the same event, name and setup is a REPLAY (nothing is added); the same id with anything else is a conflict. Always created paused.
create or replace function connector_create(p_id uuid, p_event uuid, p_label text, p_config jsonb, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r integration_connectors%rowtype; n integer;
begin
  insert into integration_connectors(id, event_id, kind, label, config, enabled, created_by) values (p_id, p_event, 'feed', p_label, p_config, false, p_user)
  on conflict (id) do nothing;
  get diagnostics n = row_count;
  select * into r from integration_connectors where id = p_id;
  if r.event_id <> p_event or r.label <> p_label or r.config <> p_config then return jsonb_build_object('status', 'conflict'); end if;
  return jsonb_build_object('status', case when n = 1 then 'created' else 'replayed' end,
    'id', r.id, 'revision', r.revision, 'enabled', r.enabled, 'archived', r.archived_at is not null, 'label', r.label, 'config', r.config);
end $$;

create or replace function connector_update(p_id uuid, p_event uuid, p_expected_revision integer, p_label text, p_config jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r integration_connectors%rowtype; changed boolean;
begin
  select * into r from integration_connectors where id = p_id and event_id = p_event for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if r.archived_at is not null then return jsonb_build_object('status', 'archived'); end if;
  if r.revision <> p_expected_revision then
    return jsonb_build_object('status', 'stale', 'current', jsonb_build_object('label', r.label, 'config', r.config, 'revision', r.revision, 'enabled', r.enabled));
  end if;
  changed := r.config <> p_config;
  -- A changed setup pauses the connection: its evidence (the hash) no longer applies and any run in flight can no longer commit (the revision moves).
  update integration_connectors set label = p_label, config = p_config, revision = revision + 1, updated_at = now(), enabled = case when changed then false else enabled end
  where id = p_id returning * into r;
  if changed then update integration_sync_state set run_id = null, lease_until = null where connector_id = p_id; end if; -- a run under the old setup loses its lease
  return jsonb_build_object('status', 'updated', 'id', r.id, 'revision', r.revision, 'enabled', r.enabled, 'paused_by_change', changed, 'label', r.label, 'config', r.config);
end $$;

create or replace function connector_set_enabled(p_id uuid, p_event uuid, p_expected_revision integer, p_enabled boolean, p_max_test_age_seconds integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r integration_connectors%rowtype; tested timestamptz;
begin
  select * into r from integration_connectors where id = p_id and event_id = p_event for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if r.archived_at is not null then return jsonb_build_object('status', 'archived'); end if;
  if r.revision <> p_expected_revision then
    return jsonb_build_object('status', 'stale', 'current', jsonb_build_object('label', r.label, 'config', r.config, 'revision', r.revision, 'enabled', r.enabled));
  end if;
  if p_enabled then
    select tested_at into tested from integration_setup_tests where event_id = p_event and config_hash = integration_config_hash(r.config);
    if tested is null or tested < now() - make_interval(secs => greatest(p_max_test_age_seconds, 1)) then return jsonb_build_object('status', 'needs_test'); end if;
  end if;
  update integration_connectors set enabled = p_enabled, revision = revision + 1, updated_at = now() where id = p_id returning * into r;
  if not p_enabled then update integration_sync_state set run_id = null, lease_until = null where connector_id = p_id; end if; -- pausing releases a run in flight's lease: it cannot commit (it is not cancelled)
  return jsonb_build_object('status', 'updated', 'id', r.id, 'revision', r.revision, 'enabled', r.enabled);
end $$;

-- Archive keeps the connector row, its copied records and its history; it only stops future use. Restore returns it PAUSED (enabling later needs a fresh setup test).
create or replace function connector_set_archived(p_id uuid, p_event uuid, p_expected_revision integer, p_archived boolean, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r integration_connectors%rowtype;
begin
  select * into r from integration_connectors where id = p_id and event_id = p_event for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if r.revision <> p_expected_revision then
    return jsonb_build_object('status', 'stale', 'current', jsonb_build_object('label', r.label, 'config', r.config, 'revision', r.revision, 'enabled', r.enabled, 'archived', r.archived_at is not null));
  end if;
  if (r.archived_at is not null) = p_archived then return jsonb_build_object('status', 'no_change', 'archived', p_archived, 'revision', r.revision); end if;
  update integration_connectors set archived_at = case when p_archived then now() else null end, archived_by = case when p_archived then p_user else null end,
    enabled = false, revision = revision + 1, updated_at = now() where id = p_id returning * into r;
  if p_archived then update integration_sync_state set run_id = null, lease_until = null where connector_id = p_id; end if; -- a run in flight loses its lease and cannot commit
  return jsonb_build_object('status', 'updated', 'id', r.id, 'revision', r.revision, 'enabled', r.enabled, 'archived', r.archived_at is not null);
end $$;

create or replace function connector_run_begin(p_id uuid, p_event uuid, p_run uuid, p_expected_revision integer, p_lease_seconds integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r integration_connectors%rowtype; s integration_sync_state%rowtype; existed boolean := true;
begin
  select * into r from integration_connectors where id = p_id and event_id = p_event for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if r.archived_at is not null then return jsonb_build_object('status', 'archived'); end if;
  if not r.enabled then return jsonb_build_object('status', 'off'); end if;
  if r.revision <> p_expected_revision then return jsonb_build_object('status', 'stale', 'revision', r.revision); end if;
  select * into s from integration_sync_state where connector_id = p_id for update;
  if not found then
    existed := false;
    insert into integration_sync_state(connector_id, event_id, state, version, config_revision) values (p_id, p_event, '{}'::jsonb, 0, r.revision) returning * into s;
  end if;
  if s.run_id is not null and s.lease_until is not null and s.lease_until > now() then return jsonb_build_object('status', 'busy', 'lease_until', s.lease_until); end if;
  update integration_sync_state set run_id = p_run, lease_until = now() + make_interval(secs => greatest(p_lease_seconds, 5)) where connector_id = p_id returning * into s;
  return jsonb_build_object('status', 'started', 'version', s.version, 'state', s.state, 'state_existed', existed, 'config_revision', s.config_revision, 'lease_until', s.lease_until);
end $$;

create or replace function connector_run_commit(p_id uuid, p_run uuid, p_expected_version integer, p_expected_revision integer, p_state jsonb, p_final boolean, p_lease_seconds integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r integration_connectors%rowtype; s integration_sync_state%rowtype;
begin
  select * into r from integration_connectors where id = p_id for update; -- same lock order as every lifecycle function: connector first
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if r.archived_at is not null then return jsonb_build_object('status', 'archived'); end if;
  if not r.enabled then return jsonb_build_object('status', 'paused'); end if;
  if r.revision <> p_expected_revision then return jsonb_build_object('status', 'stale_config', 'revision', r.revision); end if;
  select * into s from integration_sync_state where connector_id = p_id for update;
  if not found then return jsonb_build_object('status', 'no_state'); end if;
  if s.run_id is distinct from p_run then return jsonb_build_object('status', 'lost'); end if;
  if s.lease_until is null or s.lease_until <= now() then return jsonb_build_object('status', 'expired'); end if;
  if s.version <> p_expected_version then return jsonb_build_object('status', 'stale_version', 'version', s.version); end if;
  update integration_sync_state set state = p_state, version = version + 1, updated_at = now(), committed_at = now(), config_revision = r.revision,
    run_id = case when p_final then null else run_id end, lease_until = case when p_final then null else now() + make_interval(secs => greatest(p_lease_seconds, 5)) end
  where connector_id = p_id returning * into s;
  return jsonb_build_object('status', 'committed', 'version', s.version);
end $$;

-- Which saved connections of an event have a setup test that still matches their CURRENT setup (the hash is computed here, never by a client).
create or replace function connector_test_status(p_event uuid)
returns table(connector_id uuid, tested_at timestamptz, records integer, has_more boolean)
language sql security definer stable set search_path = public as $$
  select c.id, t.tested_at, t.records, t.has_more
  from integration_connectors c join integration_setup_tests t on t.event_id = c.event_id and t.config_hash = integration_config_hash(c.config)
  where c.event_id = p_event;
$$;

create or replace function connector_run_abort(p_id uuid, p_run uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update integration_sync_state set run_id = null, lease_until = null where connector_id = p_id and run_id = p_run;
  return jsonb_build_object('status', 'released');
end $$;

revoke all on function integration_config_hash(jsonb) from public, anon, authenticated;
revoke all on function connector_record_setup_test(uuid, jsonb, uuid, integer, boolean) from public, anon, authenticated;
revoke all on function connector_create(uuid, uuid, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function connector_update(uuid, uuid, integer, text, jsonb) from public, anon, authenticated;
revoke all on function connector_set_enabled(uuid, uuid, integer, boolean, integer) from public, anon, authenticated;
revoke all on function connector_set_archived(uuid, uuid, integer, boolean, uuid) from public, anon, authenticated;
revoke all on function connector_run_begin(uuid, uuid, uuid, integer, integer) from public, anon, authenticated;
revoke all on function connector_run_commit(uuid, uuid, integer, integer, jsonb, boolean, integer) from public, anon, authenticated;
revoke all on function connector_run_abort(uuid, uuid) from public, anon, authenticated;
revoke all on function connector_test_status(uuid) from public, anon, authenticated;
grant execute on function integration_config_hash(jsonb) to service_role;
grant execute on function connector_record_setup_test(uuid, jsonb, uuid, integer, boolean) to service_role;
grant execute on function connector_create(uuid, uuid, text, jsonb, uuid) to service_role;
grant execute on function connector_update(uuid, uuid, integer, text, jsonb) to service_role;
grant execute on function connector_set_enabled(uuid, uuid, integer, boolean, integer) to service_role;
grant execute on function connector_set_archived(uuid, uuid, integer, boolean, uuid) to service_role;
grant execute on function connector_run_begin(uuid, uuid, uuid, integer, integer) to service_role;
grant execute on function connector_run_commit(uuid, uuid, integer, integer, jsonb, boolean, integer) to service_role;
grant execute on function connector_run_abort(uuid, uuid) to service_role;
grant execute on function connector_test_status(uuid) to service_role;
commit;
