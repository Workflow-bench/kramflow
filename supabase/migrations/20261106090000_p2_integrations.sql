-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/p2_integrations.sql on an isolated database first.
-- P2 full pass, operational connectors (inventory KF-302..306): read-only sync from a source system, its health, and signed webhook de-duplication.
--
--   integration_connectors   one configured source per row. Created DISABLED. Holds a secret REFERENCE (a name), never a secret.
--   integration_sync_state   the engine's state (checkpoint, snapshots, dead letters), one row per connector.
--   webhook_deliveries       delivery ids already seen, so a repeated delivery is answered, not processed twice.
--
-- Additive. Depends on 20261029090000_planning_foundation.sql (has_event_access, has_event_edit_access).
begin;
-- R1 F1: server-controlled destination bindings. An OPERATOR installs (event, key) -> host + the NAME of a server secret, with the service role. No route and no authenticated role
-- can insert or edit one, so an event owner can neither pick a host nor reach a credential nobody authorised for their event. Connectors only NAME a binding key.
create table if not exists integration_destinations (
  event_id uuid not null references events(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_-]{1,39}$'),
  label text not null check (length(label) between 1 and 80),
  host text not null check (host = lower(host) and host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  secret_ref text check (secret_ref is null or secret_ref ~ '^[A-Z][A-Z0-9_]{2,60}$'),
  approved_by text not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (event_id, key)
);
alter table integration_destinations enable row level security;
revoke all on integration_destinations from anon, authenticated;

create table if not exists integration_connectors (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  kind text not null check (kind in ('feed')),
  label text not null check (length(label) between 1 and 80),
  config jsonb not null check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 8000),
  enabled boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table integration_connectors enable row level security;
drop policy if exists "editors read integration_connectors" on integration_connectors;
create policy "editors read integration_connectors" on integration_connectors for select to authenticated using (has_event_edit_access(event_id));
revoke all on integration_connectors from anon;
revoke insert, update, delete on integration_connectors from authenticated;

create table if not exists integration_sync_state (
  connector_id uuid primary key references integration_connectors(id) on delete cascade,
  event_id uuid not null references events(id) on delete cascade,
  state jsonb not null default '{}'::jsonb check (jsonb_typeof(state) = 'object' and pg_column_size(state) <= 4000000),
  updated_at timestamptz not null default now()
);
alter table integration_sync_state enable row level security;
revoke all on integration_sync_state from anon, authenticated;

create table if not exists webhook_deliveries (
  connector_id uuid not null references integration_connectors(id) on delete cascade,
  delivery_id text not null check (length(delivery_id) between 1 and 200),
  received_at timestamptz not null default now(),
  primary key (connector_id, delivery_id)
);
alter table webhook_deliveries enable row level security;
revoke all on webhook_deliveries from anon, authenticated;
commit;
