-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/show_readiness.sql on an isolated database first.
-- Batch 3: one requirements / readiness model (inventory KF-160..167, 174..177, 193..196, 206..209, 227..229).
--
--   people               who (crew, presenters, escorts). Contact details are NOT here.
--   person_contacts      phone / email, readable only by editors and owners (same posture as program_contacts).
--   requirements         what the show needs, scoped to the event / a show / a cue, with owner and criticality. Says nothing about readiness.
--   requirement_assignments  what or who fills it, with call information. A booking fact, never a readiness fact.
--   readiness_assertions APPEND-ONLY statements ("tested ready", "flagged", "exception accepted") with actor, time, plan version and
--                        cue fingerprint, file version. Readiness is derived from these; no status column exists to go green by accident.
--   media_assets         references to files (name, version, approval, access check, link, fallback copy). The file itself is not stored here.
--   event_essentials     access, parking, map, contacts note, call sheet, emergency instructions, with an audience.
--
-- Every table is written only through the service role (the app's routes check capabilities first). Members read non-sensitive tables.
-- Depends on 20261029090000_planning_foundation.sql (has_event_access, has_event_edit_access, event_member_scopes).
begin;

-- A new scoped preset: a named specialist for a show or department.
alter table event_member_scopes drop constraint if exists event_member_scopes_role_preset_check;
alter table event_member_scopes add constraint event_member_scopes_role_preset_check
  check (role_preset in ('observer', 'caller', 'controller', 'presenter', 'editor', 'viewer', 'specialist'));

create table if not exists people (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  department text check (length(department) <= 80),
  user_id uuid,                               -- the signed-in account this person uses, if any (their personal page)
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  removed_at timestamptz
);
create index if not exists people_event_idx on people(event_id) where removed_at is null;
create index if not exists people_user_idx on people(event_id, user_id) where user_id is not null;

create table if not exists person_contacts (
  person_id uuid primary key references people(id) on delete cascade,
  event_id uuid not null references events(id) on delete cascade,
  phone text check (length(phone) <= 40),
  email text check (length(email) <= 200),
  updated_at timestamptz not null default now()
);
create index if not exists person_contacts_event_idx on person_contacts(event_id);

create table if not exists requirements (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  kind text not null check (kind in ('person', 'role', 'resource', 'media', 'space', 'document')),
  scope_level text not null check (scope_level in ('event', 'show', 'section', 'cue')),
  scope_id text,                              -- sessions.id, partitions.id (section) or programs.id; null for the whole event. No FK: a moved or deleted cue is reported, not cascaded.
  title text not null check (length(title) between 1 and 160),
  quantity integer not null default 1 check (quantity between 1 and 500),
  window_start timestamptz,
  window_end timestamptz,
  location text check (length(location) <= 160),
  criticality text not null check (criticality in ('critical', 'important', 'optional')),
  department text check (length(department) <= 80),
  owner_name text check (length(owner_name) <= 120),
  owner_user_id uuid,
  stale_after_minutes integer check (stale_after_minutes between 5 and 43200),
  required_stage text check (length(required_stage) <= 40),
  media_asset_id uuid,
  details jsonb not null default '{}'::jsonb,   -- small facts only (stage, mic, escort, script version). No contact details.
  source_system text check (length(source_system) <= 80),
  source_ref text check (length(source_ref) <= 200),
  source_url text check (length(source_url) <= 500),
  source_synced_at timestamptz,
  source_updated_at timestamptz,
  source_unknown boolean not null default false,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  removed_at timestamptz,
  check ((scope_level = 'event') = (scope_id is null)),
  check (window_end is null or window_start is null or window_end >= window_start),
  check (jsonb_typeof(details) = 'object')
);
create index if not exists requirements_event_idx on requirements(event_id) where removed_at is null;
create index if not exists requirements_scope_idx on requirements(event_id, scope_level, scope_id) where removed_at is null;

create table if not exists requirement_assignments (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  requirement_id uuid not null references requirements(id) on delete cascade,
  label text not null check (length(label) between 1 and 160),
  person_id uuid references people(id) on delete set null,
  mode text not null check (mode in ('internal', 'manual', 'external')),
  source_system text, source_ref text, source_url text, source_synced_at timestamptz, source_updated_at timestamptz,
  source_unknown boolean not null default false,
  call_time timestamptz,
  call_location text check (length(call_location) <= 160),
  release_time timestamptz,
  call_version integer not null default 1,
  invited_at timestamptz,
  response text check (response in ('accepted', 'declined')),
  responded_at timestamptz,
  issued_version integer,
  issued_at timestamptz,
  acknowledged_version integer,
  acknowledged_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  check (release_time is null or call_time is null or release_time > call_time),
  check ((response is null) = (responded_at is null)),
  check ((issued_version is null) = (issued_at is null)),
  check (acknowledged_version is null or issued_version is not null)
);
create index if not exists requirement_assignments_req_idx on requirement_assignments(requirement_id) where removed_at is null;
create index if not exists requirement_assignments_person_idx on requirement_assignments(event_id, person_id) where removed_at is null and person_id is not null;

create table if not exists readiness_assertions (
  id uuid primary key,                        -- chosen by the client: a retried statement is recognised, not duplicated
  event_id uuid not null references events(id) on delete cascade,
  requirement_id uuid not null references requirements(id) on delete cascade,
  assignment_id uuid references requirement_assignments(id) on delete set null,
  stage text not null check (length(stage) between 1 and 40),
  outcome text not null check (outcome in ('confirmed', 'flagged', 'override', 'withdrawn')),
  actor_user_id uuid,
  actor_name text not null check (length(actor_name) between 1 and 120),
  at timestamptz not null default now(),
  plan_version integer,
  cue_fingerprint text check (length(cue_fingerprint) <= 40),
  asset_version integer,
  note text check (length(note) <= 500),
  expires_at timestamptz,
  -- Who the statement is about. Bound to ONE assignment: that assignment's identity (person/item) when it was made, so a replacement does not inherit it.
  -- A whole-requirement confirmation instead records exactly which assignments it covered (assignment id -> identity); a later or replaced one is not covered.
  assignment_identity text check (length(assignment_identity) <= 40),
  covers jsonb check (covers is null or jsonb_typeof(covers) = 'object'),
  check (covers is null or (outcome = 'confirmed' and assignment_id is null)),
  check (assignment_identity is null or assignment_id is not null),
  check (outcome <> 'override' or (note is not null and length(btrim(note)) >= 3)),
  check (outcome <> 'flagged' or (note is not null and length(btrim(note)) >= 3))
);
create index if not exists readiness_assertions_req_idx on readiness_assertions(requirement_id, at);
create index if not exists readiness_assertions_event_idx on readiness_assertions(event_id, at desc);

-- Append-only: a statement is never edited or deleted. Withdrawing is a NEW statement.
create or replace function readiness_assertions_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    -- ON DELETE SET NULL on assignment_id is the only permitted change (a removed assignment must not block its history).
    if (to_jsonb(new) - 'assignment_id') = (to_jsonb(old) - 'assignment_id') then return new; end if;
  end if;
  raise exception 'readiness_assertions is append-only' using errcode = 'restrict_violation';
end;
$$;
drop trigger if exists readiness_assertions_no_update on readiness_assertions;
create trigger readiness_assertions_no_update before update on readiness_assertions for each row execute function readiness_assertions_append_only();
drop trigger if exists readiness_assertions_no_delete on readiness_assertions;
create trigger readiness_assertions_no_delete before delete on readiness_assertions for each row
  when (pg_trigger_depth() = 0) execute function readiness_assertions_append_only();

create table if not exists media_assets (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  name text not null check (length(name) between 1 and 160),
  kind text not null check (kind in ('video', 'audio', 'slides', 'image', 'document', 'other')),
  version integer not null default 1,
  approval text not null default 'unreviewed' check (approval in ('unreviewed', 'approved', 'rejected')),
  approved_for_version integer,
  approved_by_name text,
  approved_at timestamptz,
  accessible boolean,                         -- null = never checked
  accessible_checked_at timestamptz,
  location_url text check (length(location_url) <= 500),
  essential boolean not null default false,
  fallback_cached_at timestamptz,
  fallback_version integer,
  replaced_at timestamptz,
  removed_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((approval = 'unreviewed') = (approved_for_version is null))
);
create index if not exists media_assets_event_idx on media_assets(event_id) where removed_at is null;
alter table requirements drop constraint if exists requirements_media_asset_fk;
alter table requirements add constraint requirements_media_asset_fk foreign key (media_asset_id) references media_assets(id) on delete set null;

create table if not exists event_essentials (
  event_id uuid not null references events(id) on delete cascade,
  key text not null check (key in ('access', 'parking', 'venue_map', 'contacts', 'call_sheet', 'emergency', 'support_owner')),
  body text not null default '' check (length(body) <= 4000),
  audience text not null check (audience in ('crew', 'all')),
  asset_id uuid references media_assets(id) on delete set null,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by_name text,
  primary key (event_id, key)
);

-- Row security: members read the non-sensitive tables; only editors and owners read contacts; nobody writes except the service role.
do $$
declare t text;
begin
  foreach t in array array['people', 'person_contacts', 'requirements', 'requirement_assignments', 'readiness_assertions', 'media_assets', 'event_essentials'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon', t);
    execute format('revoke insert, update, delete on %I from authenticated', t);
  end loop;
end $$;
drop policy if exists "members read people" on people;
create policy "members read people" on people for select to authenticated using (has_event_access(event_id));
drop policy if exists "editors read person_contacts" on person_contacts;
create policy "editors read person_contacts" on person_contacts for select to authenticated using (has_event_edit_access(event_id));
drop policy if exists "members read requirements" on requirements;
create policy "members read requirements" on requirements for select to authenticated using (has_event_access(event_id));
drop policy if exists "members read requirement_assignments" on requirement_assignments;
create policy "members read requirement_assignments" on requirement_assignments for select to authenticated using (has_event_access(event_id));
drop policy if exists "members read readiness_assertions" on readiness_assertions;
create policy "members read readiness_assertions" on readiness_assertions for select to authenticated using (has_event_access(event_id));
drop policy if exists "members read media_assets" on media_assets;
create policy "members read media_assets" on media_assets for select to authenticated using (has_event_access(event_id));
drop policy if exists "members read event_essentials" on event_essentials;
create policy "members read event_essentials" on event_essentials for select to authenticated using (has_event_access(event_id) and (audience = 'all' or has_event_edit_access(event_id)));

-- The one atomic write of a statement. The route compares what the person was looking at (version of the requirement, identity of the assignment or
-- the whole roster, version of the file) with what it read; this makes the insert itself conditional on that same state still being true, under share
-- locks, in one transaction. A replacement, addition, removal or file replacement that lands between the route's read and this insert refuses the
-- statement ('conflict'); a retry of the same statement id is 'duplicate'. Nothing here trusts a client-supplied identity: the identities were compared
-- by the route against server facts, and only versions the route itself read are passed in.
create or replace function apply_readiness_assertion(
  p_event_id uuid,
  p_requirement_id uuid,
  p_requirement_version integer,
  p_assignments jsonb,
  p_roster_size integer,
  p_media_id uuid,
  p_media_version integer,
  p_row jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rq requirements%rowtype;
  a record;
  n integer;
  m media_assets%rowtype;
  new_row readiness_assertions%rowtype;
begin
  select * into rq from requirements where id = p_requirement_id and event_id = p_event_id for share;
  if not found or rq.removed_at is not null or rq.version <> p_requirement_version then
    return jsonb_build_object('status', 'conflict');
  end if;

  for a in select key as id, value::integer as version from jsonb_each_text(coalesce(p_assignments, '{}'::jsonb)) loop
    perform 1 from requirement_assignments x
      where x.id = a.id::uuid and x.requirement_id = p_requirement_id and x.removed_at is null and x.version = a.version for share;
    if not found then
      return jsonb_build_object('status', 'conflict');
    end if;
  end loop;

  if p_roster_size is not null then
    -- Lock every active assignment of the requirement, then count: an assignment added or removed since the route read the roster changes the count.
    select count(*) into n from (select 1 from requirement_assignments x where x.requirement_id = p_requirement_id and x.removed_at is null for share) q;
    if n <> p_roster_size then
      return jsonb_build_object('status', 'conflict');
    end if;
  end if;

  if p_media_id is not null then
    select * into m from media_assets where id = p_media_id and event_id = p_event_id for share;
    if not found or m.removed_at is not null or m.version <> p_media_version then
      return jsonb_build_object('status', 'conflict');
    end if;
  end if;

  if exists (select 1 from readiness_assertions where id = (p_row->>'id')::uuid) then
    return jsonb_build_object('status', 'duplicate');
  end if;
  insert into readiness_assertions select * from jsonb_populate_record(null::readiness_assertions, p_row) returning * into new_row;
  return jsonb_build_object('status', 'applied', 'row', to_jsonb(new_row));
end;
$$;
revoke all on function apply_readiness_assertion(uuid, uuid, integer, jsonb, integer, uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function apply_readiness_assertion(uuid, uuid, integer, jsonb, integer, uuid, integer, jsonb) to service_role;

commit;
