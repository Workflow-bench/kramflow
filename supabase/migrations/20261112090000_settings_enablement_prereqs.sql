-- ============================================================================
-- Settings enablement prerequisites (Settings 02 and the readiness source report).
--
-- A database that has only the base schema, the same-event auditorium triggers and none of the planning work cannot serve Settings page 2:
--   * Defaults needs events.time_format, events.metadata and account_defaults.
--   * People and crew roles, Equipment and spaces, and Media and documents are read from people, requirements, requirement_assignments,
--     readiness_assertions, media_assets and event_essentials (20261101090000_show_readiness.sql), which in turn needs has_event_edit_access()
--     and event_member_scopes.
--
-- This file is the SMALLEST safe subset of 20261029090000_planning_foundation.sql and 20261102090000_p2_editorial.sql. It copies those
-- statements unchanged and leaves the rest out on purpose:
--   NOT included: program_contacts and the trigger that moves presenter_contact (a data transformation of existing contacts), runs,
--   plan_acknowledgements, record_lineage, plan_issues approval, archive/cancel columns, transfer_event_owner, program_locks, program_trash,
--   object_history, user_view_defaults, programs.published_number.
-- Additive only: no table or column is dropped, renamed or retyped; every statement is create-if-not-exists or create-or-replace, and the file
-- can be run twice. No existing row is read, changed or deleted. Apply 20261101090000_show_readiness.sql directly after this file.
-- ============================================================================
begin;

-- Who may edit (owner or an accepted editor collaborator). Same body as planning_foundation section 0.
create or replace function has_event_edit_access(p_event_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from events e
    where e.id = p_event_id
      and (
        e.owner_id = auth.uid()
        or exists (
          select 1 from event_collaborators c
          where c.event_id = e.id and c.user_id = auth.uid() and c.role = 'editor' and c.status = 'accepted'
        )
      )
  );
$$;

-- Same execute posture as the existing has_event_access(): signed-in roles and the service role only, never anon or public. RLS policies call it as the
-- querying role, so authenticated needs EXECUTE. (The original planning_foundation body left the default; this is a tightening, not a widening.)
revoke all on function has_event_edit_access(uuid) from public, anon;
grant execute on function has_event_edit_access(uuid) to authenticated, service_role;

-- planning_foundation section 8: the event's time format. Existing events get the default shown today ('12h'); no stored value is rewritten.
alter table events add column if not exists time_format text not null default '12h' check (time_format in ('12h', '24h'));

-- p2_editorial: optional event details after essential setup.
alter table events add column if not exists metadata jsonb not null default '{}'::jsonb;

-- p2_editorial: an account owner's defaults. Own-row read only; written through the service role by /api/me/account-defaults.
create table if not exists account_defaults (
  owner_user_id uuid primary key,
  defaults jsonb not null default '{}'::jsonb,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
alter table account_defaults enable row level security;
drop policy if exists "own account defaults" on account_defaults;
create policy "own account defaults" on account_defaults for select to authenticated using (owner_user_id = auth.uid());
revoke all on account_defaults from anon;
revoke insert, update, delete on account_defaults from authenticated;

-- planning_foundation section 9: scoped capability grants. No policy: read and written only through the service role.
create table if not exists event_member_scopes (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  user_id uuid not null,
  role_preset text not null check (role_preset in ('observer', 'caller', 'controller', 'presenter', 'editor', 'viewer')),
  scope_kind text not null check (scope_kind in ('organization', 'event', 'show', 'department')),
  scope_id text not null,
  only_capabilities text[],
  created_at timestamptz not null default now(),
  created_by_user_id uuid,
  unique (event_id, user_id, role_preset, scope_kind, scope_id)
);
alter table event_member_scopes enable row level security;
revoke all on event_member_scopes from anon, authenticated;

commit;
