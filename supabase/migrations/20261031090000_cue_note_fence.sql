-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/cue_note_fence.sql on an isolated database first.
-- Batch 2 R2 (R2-F1): fence a cue note against the cue itself.
--
-- A show-scoped member may write a note on a cue only while that cue is in their show. The cue's show lives on programs, and the planning
-- editor can move or delete the cue without changing live_state.version, so a compare-and-swap on live_state alone does not protect it.
-- apply_cue_note takes a SHARE lock on the cue row (a concurrent move/delete/update of that row waits until this transaction ends),
-- checks event + show + version against what the caller was authorized with, then performs the live_state compare-and-swap and
-- records the receipt, all in one transaction. Any mismatch writes nothing.
--
-- Depends on 20261028090000_live_command_receipts.sql (live_command_receipts, same advisory-lock convention).
begin;

create or replace function apply_cue_note(
  p_event_id uuid,
  p_program_id uuid,
  p_expected_session_id text,
  p_expected_program_version integer,
  p_expected_version integer,
  p_patch jsonb,
  p_command_id uuid default null,
  p_actor text default null,
  p_client text default null,
  p_action text default null,
  p_payload_hash text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r live_command_receipts%rowtype;
  cue programs%rowtype;
  new_row live_state%rowtype;
begin
  if p_command_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_event_id::text || ':' || p_command_id::text, 0));
    select * into r from live_command_receipts where event_id = p_event_id and command_id = p_command_id;
    if found then
      if r.actor = p_actor and r.client_id is not distinct from p_client and r.action = p_action and r.payload_hash = p_payload_hash then
        return jsonb_build_object('status', 'replayed', 'version', r.applied_version,
          'state', (select to_jsonb(ls) from live_state ls where ls.event_id = p_event_id));
      end if;
      return jsonb_build_object('status', 'mismatch');
    end if;
  end if;

  -- Blocks a concurrent move/delete of this cue until we commit; sees the committed row if one already happened.
  select * into cue from programs where id = p_program_id and event_id = p_event_id for share;
  if not found then
    return jsonb_build_object('status', 'cue_missing');
  end if;
  if cue.session_id is distinct from p_expected_session_id or cue.version <> p_expected_program_version then
    return jsonb_build_object('status', 'cue_changed');
  end if;

  update live_state set
    notes_overrides = case when p_patch ? 'notes_overrides' then p_patch->'notes_overrides' else notes_overrides end,
    version = version + 1,
    updated_at = now()
  where event_id = p_event_id and version = p_expected_version
  returning * into new_row;

  if not found then
    return jsonb_build_object('status', 'conflict');
  end if;

  if p_command_id is not null then
    insert into live_command_receipts (event_id, command_id, actor, client_id, action, payload_hash, applied_version)
    values (p_event_id, p_command_id, p_actor, p_client, p_action, p_payload_hash, new_row.version);
  end if;

  return jsonb_build_object('status', 'applied', 'version', new_row.version, 'state', to_jsonb(new_row));
end;
$$;

revoke all on function apply_cue_note(uuid, uuid, text, integer, integer, jsonb, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function apply_cue_note(uuid, uuid, text, integer, integer, jsonb, uuid, text, text, text, text) to service_role;

commit;
