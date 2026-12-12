-- PREPARED, NOT APPLIED to hosted. Apply on isolated databases only; run supabase/tests/device_control_lifecycle.sql afterwards (rolled back).
-- Settings 08 R1 (M1): the reviewed show / run / issued version is validated INSIDE the same transaction that records the intent. EXTERNAL EXECUTION STAYS OFF (CONTROL_ADAPTERS_ENABLED = false). Nothing here sends a command or opens a connection.
--
-- APPLY ORDER (fresh install and already-installed alike):
--   1. 20261108090000_p2_control_state.sql
--   2. 20261120090000_device_control_lifecycle.sql   (left byte-identical; it was already applied on the isolated databases)
--   3. this file (create or replace of control_arm with the SAME signature; no table, column, index, grant or row changes)
-- It needs `runs`, `live_state`, `plan_issues` and `sessions` to EXIST for an Arm to be possible. Where `runs` or `plan_issues` is missing (a minimal schema without the planning/live-execution chain) control_arm answers
-- status 'run_unavailable' and writes nothing: Arm fails closed. The kill (control_disarm), pairing and the snapshot do not depend on any of them. The planning chain is NOT applied by this file.
--
-- SERIALISATION RULE. control_arm takes locks in ONE fixed order, all held until commit:
--   1. control_epochs row FOR UPDATE            (per event; serialises Arm / replace-intent / Disarm: unchanged linearization point for the epoch)
--   2. live_state row FOR SHARE                 (blocks a concurrent change of the active show until this transaction ends; a writer that has already committed is seen)
--   3. runs row (the event's running LIVE run of that show) FOR SHARE   (blocks ending / aborting / re-basing that run until this transaction ends)
--   4. plan_issues row of the run's basis FOR SHARE
-- No writer of those tables takes the epoch row, so there is no lock cycle. The checks run AFTER the lock, on rows the transaction holds, so for each racing writer there are exactly two outcomes:
--   writer commits first -> the Arm sees the new state and is refused (stale_run / no_run) with NO intent, NO epoch increment and NO history;
--   Arm commits first    -> the writer waits for it; the intent was recorded for the run as it stood at the Arm's linearization point (a later end of that run is then an ordinary, visible change).
-- Starting a NEW run needs no lock here: a run can only start while no live run of the show is running (unique index), and an Arm for a run that is no longer the running one is refused when it checks.
-- Order of answers for a request: invalid input -> (same attempt) replay or conflict -> stale epoch -> run checks -> write. An identical replay returns the stored row exactly as stored (including a later disarm) and never re-opens it;
-- a fresh request with a NEW attempt id is checked against the live run even if its body equals an old one.
begin;

create or replace function control_arm(p_event uuid, p_actor uuid, p_attempt uuid, p_show text, p_run text, p_issue_version integer, p_commands text[], p_minutes integer, p_expected_epoch integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e control_epochs; a control_armings; cmds text[]; v_intent jsonb; replaced uuid[];
  v_active text; v_run_id uuid; v_basis_kind text; v_basis_issue uuid; v_basis_version integer; v_issue_ok boolean; v_cur jsonb;
begin
  if p_attempt is null or p_event is null then return jsonb_build_object('status', 'invalid'); end if;
  if p_run is null or btrim(p_run) = '' or p_show is null or btrim(p_show) = '' then return jsonb_build_object('status', 'invalid_target'); end if;
  if p_issue_version is null or p_issue_version < 1 then return jsonb_build_object('status', 'invalid_target'); end if;
  if p_commands is null or cardinality(p_commands) < 1 or cardinality(p_commands) > 4 or array_position(p_commands, null) is not null then return jsonb_build_object('status', 'invalid_commands'); end if;
  select coalesce(array_agg(c order by c), '{}') into cmds from (select distinct unnest(p_commands) c) s;
  if cardinality(cmds) <> cardinality(p_commands) or not (cmds <@ array['next','hold','resume','start']) then return jsonb_build_object('status', 'invalid_commands'); end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 120 then return jsonb_build_object('status', 'invalid_minutes'); end if;
  if p_expected_epoch is null or p_expected_epoch < 0 then return jsonb_build_object('status', 'invalid'); end if;
  v_intent := jsonb_build_object('kind', 'arm', 'show', p_show, 'run', p_run, 'issueVersion', p_issue_version, 'commands', to_jsonb(cmds), 'minutes', p_minutes, 'expectedEpoch', p_expected_epoch);
  insert into control_epochs (event_id) values (p_event) on conflict do nothing;
  select * into e from control_epochs where event_id = p_event for update;   -- lock 1: linearization point for the epoch
  select * into a from control_armings where event_id = p_event and attempt_id = p_attempt;
  if found then
    if a.intent is not null and a.intent = v_intent then return jsonb_build_object('status', 'replay', 'arming', control_arming_json(a), 'epoch', e.epoch); end if;
    return jsonb_build_object('status', 'conflict');
  end if;
  if e.epoch <> p_expected_epoch then return jsonb_build_object('status', 'stale', 'epoch', e.epoch); end if;

  -- The reviewed target, validated on rows THIS transaction now holds. Nothing the caller submitted is trusted as a fact about the run.
  if to_regclass('public.runs') is null or to_regclass('public.plan_issues') is null or to_regclass('public.live_state') is null or to_regclass('public.sessions') is null then
    return jsonb_build_object('status', 'run_unavailable');
  end if;
  select active_session_id::text into v_active from live_state where event_id = p_event for share;           -- lock 2
  if not found or v_active is null then return jsonb_build_object('status', 'no_run', 'current', null); end if;
  select id, basis_kind, basis_issue_id, basis_version_number into v_run_id, v_basis_kind, v_basis_issue, v_basis_version
    from runs where event_id = p_event and show_id = v_active and kind = 'live' and state = 'running' for share;  -- lock 3
  if not found then return jsonb_build_object('status', 'no_run', 'current', jsonb_build_object('showId', v_active, 'runId', null, 'issueVersion', null)); end if;
  v_issue_ok := false;
  if v_basis_kind = 'issue' and v_basis_issue is not null and v_basis_version is not null then
    perform 1 from plan_issues where id = v_basis_issue and event_id = p_event and version_number = v_basis_version for share;   -- lock 4
    v_issue_ok := found;
  end if;
  if not v_issue_ok then return jsonb_build_object('status', 'no_run', 'current', jsonb_build_object('showId', v_active, 'runId', v_run_id::text, 'issueVersion', null)); end if;
  v_cur := jsonb_build_object('showId', v_active, 'runId', v_run_id::text, 'issueVersion', v_basis_version);
  if v_active <> p_show or v_run_id::text <> p_run or v_basis_version <> p_issue_version then return jsonb_build_object('status', 'stale_run', 'current', v_cur); end if;
  perform 1 from sessions where id = p_show and event_id = p_event;
  if not found then return jsonb_build_object('status', 'stale_run', 'current', v_cur); end if;

  with r as (update control_armings set disarmed_at = now(), disarmed_by = p_actor, disarm_reason = 'replaced' where event_id = p_event and disarmed_at is null and expires_at > now() returning id)
    select coalesce(array_agg(id), '{}') into replaced from r;
  update control_epochs set epoch = epoch + 1, updated_at = now() where event_id = p_event returning * into e;
  insert into control_armings (id, event_id, run_id, issue_version, commands, armed_by, armed_at, expires_at, attempt_id, epoch, show_id, intent)
    values (gen_random_uuid(), p_event, p_run, p_issue_version, cmds, p_actor, now(), now() + make_interval(mins => p_minutes), p_attempt, e.epoch, p_show, v_intent) returning * into a;
  return jsonb_build_object('status', 'ok', 'arming', control_arming_json(a), 'epoch', e.epoch, 'replaced', to_jsonb(replaced));
end $$;

revoke all on function control_arm(uuid, uuid, uuid, text, text, integer, text[], integer, integer) from public, anon, authenticated;
grant execute on function control_arm(uuid, uuid, uuid, text, text, integer, text[], integer, integer) to service_role;

commit;
