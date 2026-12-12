-- import_cue_sheet under pg_safeupdate, as hosted API connections run it. Disposable database; everything is rolled back.
\set ON_ERROR_STOP on
load 'safeupdate';
begin;
create temp table t as select gen_random_uuid() owner_id, gen_random_uuid() ev;
grant select on t to public;
insert into auth.users (id, instance_id, aud, role, email) select owner_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'zz-safe-' || owner_id || '@example.invalid' from t;
insert into events (id, owner_id, name) select ev, owner_id, 'ZZ safeupdate' from t;

do $$
declare x t%rowtype; r jsonb; sid text; p jsonb;
begin
  select * into x from t;
  -- the guard is really active in this session
  begin
    delete from t;
    raise exception 'safeupdate is not active';
  exception when others then
    if sqlerrm not like '%WHERE clause%' then raise; end if;
  end;
  p := jsonb_build_object('sort_order', 1, 'session_id', 'zz-s', 'section_label', null, 'partition_id', null, 'type', 'item', 'name', 'Welcome',
    'description', null, 'presenter', 'Dr ZZ', 'presenter_requirement', null, 'presenter_contact', null, 'duration', 10, 'start_time', null, 'end_time', null,
    'audio_mics', false, 'audio_track', false, 'video_sidescreen', 'none', 'backdrop', false, 'video_ppt_needed', false, 'hall_lights', null, 'stage_lights', null,
    'camera_angle', null, 'props', null, 'curtains', null, 'remarks', null, 'status', 'confirmed', 'color_tag', null);
  r := import_cue_sheet(x.ev, x.owner_id,
    jsonb_build_array(jsonb_build_object('id', 'zz-s', 'sheet_name', 'S', 'event_name', 'E', 'day_label', 'Day 1', 'session_label', 'Main', 'sort_order', 0)),
    '[]'::jsonb, jsonb_build_array(p, p || jsonb_build_object('sort_order', 2, 'name', 'Close', 'presenter', null)));
  sid := r -> 'sessionIds' ->> 'zz-s';
  assert (r ->> 'programsWritten')::int = 2, 'import count ' || r::text;
  assert (select count(*) from programs where session_id = sid and event_id = x.ev) = 2, 'imported cues missing';
  -- a repeat import (the temp table is cleared again) replaces that session wholesale
  r := import_cue_sheet(x.ev, x.owner_id,
    jsonb_build_array(jsonb_build_object('id', 'zz-s', 'sheet_name', 'S', 'event_name', 'E', 'day_label', 'Day 1', 'session_label', 'Main', 'sort_order', 0)),
    '[]'::jsonb, jsonb_build_array(p || jsonb_build_object('name', 'Only')));
  assert (select string_agg(name, ',') from programs where session_id = sid) = 'Only', 'repeat did not replace';
end $$;

rollback;
\echo 'import_cue_sheet_safeupdate: PASS'
