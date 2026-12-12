-- Regression script for supabase/migrations/20261027090000_cue_import_merge_and_mappings.sql.
--
-- NOT RUN. It needs an ISOLATED database with the app schema and that
-- migration applied (never the shared demo or production). Until one is
-- separately authorized, the only checks on the migration are the static
-- source assertions in lib/import/merge-migration.test.ts: not database proof.
-- One transaction, rolled back. Reaching the final notice means every
-- expectation held.
begin;

do $$
declare
  owner uuid := gen_random_uuid();
  stranger uuid := gen_random_uuid();
  ev uuid; ev2 uuid;
  a uuid; b uuid; other uuid;
  r jsonb;
begin
  insert into auth.users (id) values (owner), (stranger);
  insert into events (owner_id, name) values (owner, 'merge regression') returning id into ev;
  insert into events (owner_id, name) values (owner, 'other event') returning id into ev2;
  insert into sessions (event_id, id, sheet_name, event_name, day_label, session_label, sort_order) values
    (ev, 'merge-reg-s1', 's', 'e', 'Day 1', 'AM', 0), (ev, 'merge-reg-s2', 's', 'e', 'Day 1', 'PM', 1), (ev2, 'merge-reg-x', 's', 'e', 'Day 1', 'AM', 0);
  insert into programs (event_id, sort_order, session_id, name, presenter, props) values (ev, 1, 'merge-reg-s1', 'Welcome', 'Dr Rao', 'Lectern') returning id into a;
  insert into programs (event_id, sort_order, session_id, name) values (ev, 2, 'merge-reg-s1', 'Keynote') returning id into b;
  insert into programs (event_id, sort_order, session_id, name) values (ev, 1, 'merge-reg-s2', 'Dinner') returning id into other;

  -- 1. updates only the named columns; others (presenter, props) untouched; version bumps; ids kept
  r := merge_cue_sheet_session(ev, owner, 'merge-reg-s1', jsonb_build_array(jsonb_build_object('id', a, 'fields', jsonb_build_object('name', 'Welcome!'))));
  if (r ->> 'updated')::int <> 1 then raise exception 'FAIL update count'; end if;
  perform 1 from programs where id = a and name = 'Welcome!' and presenter = 'Dr Rao' and props = 'Lectern' and version = 1;
  if not found then raise exception 'FAIL named-column update altered other columns or did not bump version'; end if;

  -- 2. a JSON null clears; an absent column does not
  perform merge_cue_sheet_session(ev, owner, 'merge-reg-s1', jsonb_build_array(jsonb_build_object('id', a, 'fields', jsonb_build_object('presenter', null))));
  perform 1 from programs where id = a and presenter is null and props = 'Lectern';
  if not found then raise exception 'FAIL null clear / absent column semantics'; end if;

  -- 3. new cues are appended at the end; nothing is deleted; untouched cues stay
  r := merge_cue_sheet_session(ev, owner, 'merge-reg-s1', jsonb_build_array(jsonb_build_object('fields', jsonb_build_object('name', 'Closing', 'duration', 15))));
  if (r ->> 'created')::int <> 1 then raise exception 'FAIL create count'; end if;
  perform 1 from programs where session_id = 'merge-reg-s1' and name = 'Closing' and sort_order = 3 and duration = 15 and event_id = ev;
  if not found then raise exception 'FAIL new cue not appended'; end if;
  perform 1 from programs where id = b and name = 'Keynote';
  if not found then raise exception 'FAIL untouched cue changed or deleted'; end if;

  -- 4. a cue of ANOTHER session of the same event, or of another event, is never touched
  begin
    perform merge_cue_sheet_session(ev, owner, 'merge-reg-s1', jsonb_build_array(jsonb_build_object('id', other, 'fields', jsonb_build_object('name', 'hijack'))));
    raise exception 'FAIL cross-session id was accepted';
  exception when foreign_key_violation then null; end;
  begin
    perform merge_cue_sheet_session(ev, owner, 'merge-reg-x', jsonb_build_array(jsonb_build_object('fields', jsonb_build_object('name', 'x'))));
    raise exception 'FAIL a session of another event was accepted';
  exception when foreign_key_violation then null; end;

  -- 5. the same cue twice in one call, an unknown column, and a stranger are all refused
  begin
    perform merge_cue_sheet_session(ev, owner, 'merge-reg-s1', jsonb_build_array(
      jsonb_build_object('id', b, 'fields', jsonb_build_object('name', 'one')), jsonb_build_object('id', b, 'fields', jsonb_build_object('name', 'two'))));
    raise exception 'FAIL duplicate target accepted';
  exception when unique_violation then null; end;
  begin
    perform merge_cue_sheet_session(ev, owner, 'merge-reg-s1', jsonb_build_array(jsonb_build_object('id', b, 'fields', jsonb_build_object('sort_order', 99))));
    raise exception 'FAIL non-whitelisted column accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform merge_cue_sheet_session(ev, stranger, 'merge-reg-s1', jsonb_build_array(jsonb_build_object('id', b, 'fields', jsonb_build_object('name', 'nope'))));
    raise exception 'FAIL stranger accepted';
  exception when insufficient_privilege then null; end;

  -- 6. all or nothing: a failing row rolls back the rows before it in the same call
  begin
    perform merge_cue_sheet_session(ev, owner, 'merge-reg-s1', jsonb_build_array(
      jsonb_build_object('id', b, 'fields', jsonb_build_object('name', 'should roll back')),
      jsonb_build_object('id', other, 'fields', jsonb_build_object('name', 'fails'))));
  exception when foreign_key_violation then null; end;
  perform 1 from programs where id = b and name = 'Keynote';
  if not found then raise exception 'FAIL a failed call left a partial update'; end if;

  -- 7. external_ref matches within a session and is unique per session
  perform merge_cue_sheet_session(ev, owner, 'merge-reg-s1', jsonb_build_array(jsonb_build_object('id', b, 'external_ref', 'SRC-7', 'fields', jsonb_build_object('name', 'Keynote'))));
  perform merge_cue_sheet_session(ev, owner, 'merge-reg-s1', jsonb_build_array(jsonb_build_object('external_ref', 'SRC-7', 'fields', jsonb_build_object('name', 'Keynote v2'))));
  perform 1 from programs where id = b and name = 'Keynote v2';
  if not found then raise exception 'FAIL external_ref match did not update the same cue'; end if;

  raise notice 'cue_import_merge regression: all expectations held';
end $$;

rollback;
