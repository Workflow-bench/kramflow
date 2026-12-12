-- ============================================================================
-- Reimport by identity, and saved import mappings.
-- Inventory KF-088 (make reimport predictable) and KF-094 (preserve round-trip
-- mappings), the parts that need the database.
--
-- PREPARED, NOT APPLIED, NOT RUN. Reviewable only. Applying a migration to a
-- hosted project needs separate explicit authorization, and no database test
-- of this file has been run (see supabase/tests/cue_import_merge.sql, also
-- unrun). The app does not call anything defined here yet: the CSV import's
-- "update by Cue ID" mode is a preview-only mode until this is installed and
-- a route that calls merge_cue_sheet_session is written and reviewed.
--
-- What exists today (and stays): import_cue_sheet REPLACES a session's cues
-- wholesale and gives every cue a new id. That cannot keep ids, so it cannot
-- be used to "update what the file names and leave the rest".
--
-- 1. programs.external_ref: an optional, caller-supplied stable key (for
--    example the ID column of a source system's spreadsheet). Unique within a
--    session when present. Names are never used as keys.
-- 2. merge_cue_sheet_session: updates the cues a file names (by cue id, else
--    by external_ref), creates the rest at the end of the session, and leaves
--    every other cue exactly as it is. It writes only the columns present in
--    each row's "fields" (an absent column is untouched, a JSON null clears
--    it), never deletes, never moves cues, and never changes sections.
--    One function, one transaction: any failure rolls the whole call back.
--    Trust boundary identical to import_cue_sheet: service-role caller, the
--    actor must own the event or be an accepted editor, SECURITY DEFINER with a
--    pinned search_path, execute granted to service_role only.
-- 3. import_mappings: a column mapping an EVENT keeps for reuse. It is
--    event-scoped because that is the ownership layer that exists. There is no
--    organization entity in the data model, so organization-owned mappings are
--    NOT provided by this file and KF-094 remains partial.
-- Additive: no existing table or function is altered except one new nullable
-- column.
-- ============================================================================

-- Release-candidate repair (8 December 2026): a new cue is inserted with this event's id. programs.event_id is NOT NULL
-- since 20260909091732_multitenant, so every created row used to fail. Corrected in place because this file has never been
-- applied anywhere (hosted ledger checked: not present, function absent).
begin;

alter table programs add column if not exists external_ref text;
create unique index if not exists programs_session_external_ref_key on programs(session_id, external_ref) where external_ref is not null;

create or replace function public.merge_cue_sheet_session(
  p_event_id uuid,
  p_actor_id uuid,
  p_session_id text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row jsonb;
  v_fields jsonb;
  v_id uuid;
  v_ref text;
  v_seen uuid[] := '{}';
  v_created integer := 0;
  v_updated integer := 0;
  v_next integer;
  v_allowed text[] := array[
    'type','name','start_time','end_time','duration','status','description','presenter',
    'presenter_requirement','presenter_contact','audio_mics','audio_track','video_sidescreen',
    'backdrop','video_ppt_needed','hall_lights','stage_lights','camera_angle','props','curtains',
    'remarks','color_tag'
  ];
begin
  if p_event_id is null or p_actor_id is null then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if not exists (select 1 from events e where e.id = p_event_id and e.owner_id = p_actor_id)
     and not exists (
       select 1 from event_collaborators c
       where c.event_id = p_event_id and c.user_id = p_actor_id
         and c.role = 'editor' and c.status = 'accepted'
     )
  then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'bad_rows' using errcode = '22023';
  end if;
  -- The session must belong to THIS event; a session id alone is never trusted.
  if not exists (select 1 from sessions s where s.id = p_session_id and s.event_id = p_event_id) then
    raise exception 'foreign_reference' using errcode = '23503';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('cue-session:' || p_session_id, 0));
  select coalesce(max(sort_order), 0) into v_next from programs where session_id = p_session_id;

  for v_row in select value from jsonb_array_elements(p_rows)
  loop
    v_fields := v_row -> 'fields';
    if v_fields is null or jsonb_typeof(v_fields) <> 'object' then
      raise exception 'bad_row' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_object_keys(v_fields) k where k <> all (v_allowed)) then
      raise exception 'bad_column' using errcode = '22023';
    end if;

    v_id := null;
    v_ref := nullif(btrim(v_row ->> 'external_ref'), '');
    if (v_row ->> 'id') is not null then
      v_id := (v_row ->> 'id')::uuid;
      -- an id must be a cue of this very session; another session's (or event's) cue is never touched
      if not exists (select 1 from programs p where p.id = v_id and p.session_id = p_session_id) then
        raise exception 'foreign_reference' using errcode = '23503';
      end if;
    elsif v_ref is not null then
      select p.id into v_id from programs p where p.session_id = p_session_id and p.external_ref = v_ref;
    end if;

    if v_id is not null then
      if v_id = any (v_seen) then
        raise exception 'duplicate_target' using errcode = '23505';
      end if;
      v_seen := v_seen || v_id;
      update programs p set
        type = case when v_fields ? 'type' then v_fields ->> 'type' else p.type end,
        name = case when v_fields ? 'name' then v_fields ->> 'name' else p.name end,
        start_time = case when v_fields ? 'start_time' then v_fields ->> 'start_time' else p.start_time end,
        end_time = case when v_fields ? 'end_time' then v_fields ->> 'end_time' else p.end_time end,
        duration = case when v_fields ? 'duration' then (v_fields ->> 'duration')::integer else p.duration end,
        status = case when v_fields ? 'status' then v_fields ->> 'status' else p.status end,
        description = case when v_fields ? 'description' then v_fields ->> 'description' else p.description end,
        presenter = case when v_fields ? 'presenter' then v_fields ->> 'presenter' else p.presenter end,
        presenter_requirement = case when v_fields ? 'presenter_requirement' then v_fields ->> 'presenter_requirement' else p.presenter_requirement end,
        presenter_contact = case when v_fields ? 'presenter_contact' then v_fields ->> 'presenter_contact' else p.presenter_contact end,
        audio_mics = case when v_fields ? 'audio_mics' then (v_fields ->> 'audio_mics')::boolean else p.audio_mics end,
        audio_track = case when v_fields ? 'audio_track' then (v_fields ->> 'audio_track')::boolean else p.audio_track end,
        video_sidescreen = case when v_fields ? 'video_sidescreen' then v_fields ->> 'video_sidescreen' else p.video_sidescreen end,
        backdrop = case when v_fields ? 'backdrop' then (v_fields ->> 'backdrop')::boolean else p.backdrop end,
        video_ppt_needed = case when v_fields ? 'video_ppt_needed' then (v_fields ->> 'video_ppt_needed')::boolean else p.video_ppt_needed end,
        hall_lights = case when v_fields ? 'hall_lights' then v_fields ->> 'hall_lights' else p.hall_lights end,
        stage_lights = case when v_fields ? 'stage_lights' then v_fields ->> 'stage_lights' else p.stage_lights end,
        camera_angle = case when v_fields ? 'camera_angle' then v_fields ->> 'camera_angle' else p.camera_angle end,
        props = case when v_fields ? 'props' then v_fields ->> 'props' else p.props end,
        curtains = case when v_fields ? 'curtains' then v_fields ->> 'curtains' else p.curtains end,
        remarks = case when v_fields ? 'remarks' then v_fields ->> 'remarks' else p.remarks end,
        color_tag = case when v_fields ? 'color_tag' then v_fields ->> 'color_tag' else p.color_tag end,
        external_ref = coalesce(v_ref, p.external_ref),
        version = p.version + 1,
        updated_at = now()
      where p.id = v_id and p.session_id = p_session_id;
      v_updated := v_updated + 1;
    else
      if coalesce(btrim(v_fields ->> 'name'), '') = '' then
        raise exception 'bad_row' using errcode = '22023';
      end if;
      v_next := v_next + 1;
      insert into programs (
        sort_order, event_id, session_id, type, name, start_time, end_time, duration, status, description, presenter,
        presenter_requirement, presenter_contact, audio_mics, audio_track, video_sidescreen, backdrop,
        video_ppt_needed, hall_lights, stage_lights, camera_angle, props, curtains, remarks, color_tag, external_ref
      ) values (
        v_next, p_event_id, p_session_id,
        coalesce(v_fields ->> 'type', 'item'), v_fields ->> 'name', v_fields ->> 'start_time', v_fields ->> 'end_time',
        coalesce((v_fields ->> 'duration')::integer, 0), coalesce(v_fields ->> 'status', 'confirmed'),
        v_fields ->> 'description', v_fields ->> 'presenter', v_fields ->> 'presenter_requirement', v_fields ->> 'presenter_contact',
        coalesce((v_fields ->> 'audio_mics')::boolean, false), coalesce((v_fields ->> 'audio_track')::boolean, false),
        coalesce(v_fields ->> 'video_sidescreen', 'none'), coalesce((v_fields ->> 'backdrop')::boolean, false),
        coalesce((v_fields ->> 'video_ppt_needed')::boolean, false), v_fields ->> 'hall_lights', v_fields ->> 'stage_lights',
        v_fields ->> 'camera_angle', v_fields ->> 'props', v_fields ->> 'curtains', v_fields ->> 'remarks', v_fields ->> 'color_tag', v_ref
      );
      v_created := v_created + 1;
    end if;
  end loop;

  return jsonb_build_object('created', v_created, 'updated', v_updated);
end;
$$;

revoke all on function public.merge_cue_sheet_session(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.merge_cue_sheet_session(uuid, uuid, text, jsonb) to service_role;

create table if not exists import_mappings (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  mapping_version integer not null default 1 check (mapping_version > 0),
  mapping jsonb not null,
  created_by_name text,
  created_at timestamptz not null default now(),
  unique (event_id, name)
);

alter table import_mappings enable row level security;

drop policy if exists "event members read import_mappings" on import_mappings;
create policy "event members read import_mappings" on import_mappings
  for select to authenticated using (has_event_access(event_id));

commit;
