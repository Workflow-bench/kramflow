-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/p2_templates.sql on an isolated database first.
-- P2 full pass, templates and reusable groups (inventory KF-151, 152, 153, 154):
--
--   plan_templates   numbered, unchangeable versions of a show's CONTENT (no presenters, contacts, start times, actuals, readiness, crew, secrets). Append-only.
--   template_uses    which template version a show was made from, and which template cue became which cue, so a later version can be reviewed against it.
--
-- Additive: no table or column is dropped, renamed or retyped. Depends on 20261029090000_planning_foundation.sql (has_event_access).
begin;

create table if not exists plan_templates (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  version integer not null check (version >= 1),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and pg_column_size(snapshot) <= 200000),
  notes text check (length(notes) <= 500),
  created_by uuid,
  created_by_name text check (length(created_by_name) <= 120),
  created_at timestamptz not null default now(),
  unique (event_id, name, version)
);
alter table plan_templates enable row level security;
drop policy if exists "members read plan_templates" on plan_templates;
create policy "members read plan_templates" on plan_templates for select to authenticated using (has_event_access(event_id));
revoke all on plan_templates from anon;
revoke insert, update, delete on plan_templates from authenticated;
create or replace function plan_templates_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'plan_templates is append-only: save a new version instead' using errcode = 'restrict_violation';
end;
$$;
drop trigger if exists plan_templates_no_update on plan_templates;
create trigger plan_templates_no_update before update on plan_templates for each row execute function plan_templates_append_only();
drop trigger if exists plan_templates_no_delete on plan_templates;
create trigger plan_templates_no_delete before delete on plan_templates for each row when (pg_trigger_depth() = 0) execute function plan_templates_append_only();

create table if not exists template_uses (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  template_name text not null,
  template_version integer not null,
  session_id text not null,
  key_map jsonb not null default '{}'::jsonb check (jsonb_typeof(key_map) = 'object'),
  reviewed_version integer,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (event_id, session_id)
);
alter table template_uses enable row level security;
drop policy if exists "members read template_uses" on template_uses;
create policy "members read template_uses" on template_uses for select to authenticated using (has_event_access(event_id));
revoke all on template_uses from anon;
revoke insert, update, delete on template_uses from authenticated;

commit;
