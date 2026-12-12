-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/p2_control_state.sql on an isolated database first.
-- P2 remaining-local pass (KF-318, 319, 320): what is ARMED for external control, the stages each external command reached, and one-time pairing codes for a local adapter.
-- External control itself stays OFF in the application (lib/integrations/control.ts CONTROL_ADAPTERS_ENABLED = false): these tables record state; they enable nothing. Additive; service role only.
begin;
create table if not exists control_armings (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  run_id text not null,
  issue_version integer not null check (issue_version >= 1),
  commands text[] not null check (cardinality(commands) between 1 and 4 and commands <@ array['next','hold','resume','start']),
  armed_by uuid,
  armed_at timestamptz not null default now(),
  expires_at timestamptz not null check (expires_at > armed_at and expires_at <= armed_at + interval '120 minutes'),
  disarmed_at timestamptz
);
create index if not exists control_armings_event_idx on control_armings(event_id, armed_at desc);
create table if not exists control_receipts (
  command_id text not null check (length(command_id) between 16 and 64),
  event_id uuid not null references events(id) on delete cascade,
  stage text not null check (stage in ('requested','accepted','sent','device_acknowledged','observed','unknown')),
  at timestamptz not null default now(),
  detail text check (length(detail) <= 240),
  primary key (command_id, stage)
);
create table if not exists control_pairings (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  code_hash text not null check (length(code_hash) = 64),
  label text not null check (length(label) between 1 and 60),
  created_by uuid,
  expires_at timestamptz not null,
  used_at timestamptz
);
alter table control_armings enable row level security; alter table control_receipts enable row level security; alter table control_pairings enable row level security;
revoke all on control_armings, control_receipts, control_pairings from anon, authenticated;
commit;
