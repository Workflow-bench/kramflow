-- ============================================================================
-- live_command_receipts + apply_live_command — idempotent, atomic live commands.
-- Inventory KF-134 (stable command identity, atomic receipt + action, key reuse
-- refused) and KF-135 (a lost answer can be reconciled by identity).
--
-- PREPARED, NOT APPLIED. Reviewable only. Applying a migration to a hosted
-- project needs separate explicit authorization.
--
-- Why SQL: the live route reads live_state, computes the next state in
-- application code, then writes with a compare-and-swap on `version`. That
-- already stops two writers from both applying on the same base, but it cannot
-- tell "the same command arrived twice" from "two different presses": a retry
-- after a lost answer is a NEW request that recomputes from the already-advanced
-- state and advances again. Recording the receipt in the SAME transaction as the
-- compare-and-swap is the only way to make "this command id was applied" and
-- "the show advanced" one fact. Application code alone cannot do that (separate
-- statements, many serverless instances).
--
-- Design:
--  * live_command_receipts: one row per APPLIED command, primary key
--    (event_id, command_id). Holds the actor, the device id, the action, a hash
--    of the canonical payload and the live_state version the command produced.
--    A command that did not apply (conflict, refusal) leaves no row, so it can be
--    sent again with the same id.
--  * apply_live_command(): in one transaction it (1) takes an advisory lock keyed
--    by event + command id so two simultaneous copies serialise, (2) answers a
--    replay when a receipt exists and its actor, device, action and payload hash
--    all match, (3) answers 'mismatch' when the id exists for anything else (key
--    reuse is refused, never treated as success), (4) applies the patch only if
--    live_state.version still equals p_expected_version, (5) writes the receipt.
--  * The patch is computed by the caller from the row it read and passed in as
--    JSON; only keys PRESENT in the patch are written, so an absent key keeps the
--    current value and a JSON null clears it.
--  * Access: service role only. No policy and no grant for anon or
--    authenticated, so a browser can neither read nor write receipts.
--  * Additive. No existing table or function is altered. Until it is applied and
--    LIVE_COMMAND_RECEIPTS=on is set, the live route behaves exactly as before
--    and says plainly that its answers are not idempotent.
-- ============================================================================

begin;

create table if not exists live_command_receipts (
  event_id uuid not null references events(id) on delete cascade,
  command_id uuid not null,
  actor text not null,
  client_id text,
  action text not null,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  applied_version integer not null,
  created_at timestamptz not null default now(),
  primary key (event_id, command_id)
);

create index if not exists live_command_receipts_event_created_idx on live_command_receipts(event_id, created_at desc);

alter table live_command_receipts enable row level security;
-- No policies: RLS denies every role except those that bypass it (the service role). The table
-- privileges Supabase grants to browser roles by default are revoked as well, so a mistaken
-- policy added later cannot expose receipts on its own.
revoke all on live_command_receipts from anon, authenticated;

create or replace function apply_live_command(
  p_event_id uuid,
  p_command_id uuid,
  p_actor text,
  p_client text,
  p_action text,
  p_payload_hash text,
  p_expected_version integer,
  p_patch jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r live_command_receipts%rowtype;
  new_row live_state%rowtype;
begin
  -- Two copies of one command serialise here; the second one then finds the receipt.
  perform pg_advisory_xact_lock(hashtextextended(p_event_id::text || ':' || p_command_id::text, 0));

  select * into r from live_command_receipts where event_id = p_event_id and command_id = p_command_id;
  if found then
    if r.actor = p_actor and r.client_id is not distinct from p_client and r.action = p_action and r.payload_hash = p_payload_hash then
      return jsonb_build_object(
        'status', 'replayed',
        'version', r.applied_version,
        'state', (select to_jsonb(ls) from live_state ls where ls.event_id = p_event_id)
      );
    end if;
    return jsonb_build_object('status', 'mismatch');
  end if;

  update live_state set
    active_session_id   = case when p_patch ? 'active_session_id'   then p_patch->>'active_session_id' else active_session_id end,
    paused_at           = case when p_patch ? 'paused_at'           then (p_patch->>'paused_at')::timestamptz else paused_at end,
    alert               = case when p_patch ? 'alert'               then nullif(p_patch->'alert', 'null'::jsonb) else alert end,
    progress_by_session = case when p_patch ? 'progress_by_session' then p_patch->'progress_by_session' else progress_by_session end,
    notes_overrides     = case when p_patch ? 'notes_overrides'     then p_patch->'notes_overrides' else notes_overrides end,
    item_actuals        = case when p_patch ? 'item_actuals'        then p_patch->'item_actuals' else item_actuals end,
    controller_id       = case when p_patch ? 'controller_id'       then p_patch->>'controller_id' else controller_id end,
    controller_claimed_at = case when p_patch ? 'controller_claimed_at' then (p_patch->>'controller_claimed_at')::timestamptz else controller_claimed_at end,
    version             = version + 1,
    updated_at          = now()
  where event_id = p_event_id and version = p_expected_version
  returning * into new_row;

  if not found then
    return jsonb_build_object('status', 'conflict');
  end if;

  insert into live_command_receipts (event_id, command_id, actor, client_id, action, payload_hash, applied_version)
  values (p_event_id, p_command_id, p_actor, p_client, p_action, p_payload_hash, new_row.version);

  return jsonb_build_object('status', 'applied', 'version', new_row.version, 'state', to_jsonb(new_row));
end;
$$;

revoke all on function apply_live_command(uuid, uuid, text, text, text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function apply_live_command(uuid, uuid, text, text, text, text, integer, jsonb) to service_role;

commit;
