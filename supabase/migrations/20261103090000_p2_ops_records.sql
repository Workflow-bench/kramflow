-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/p2_ops_records.sql on an isolated database first.
-- P2 full pass, operational records (inventory KF-123..127, 168..172, 178..187, 197..202, 210..218, 230..234, 243..250, 412..416 and the templates family):
--
--   ops_records         one table for the many small coordination objects around a plan (see lib/domain/ops-records.ts for the kinds, their fields, states,
--                       legal moves and visibility). The server validates everything; the database enforces shape, size and optimistic versions.
--   notification_prefs  a person's own quiet hours and escalation choices (KF-127), never another person's.
--
-- Additive: no table or column is dropped, renamed or retyped. Depends on 20261029090000_planning_foundation.sql (has_event_access, has_event_edit_access)
-- and 20261102090000_p2_editorial.sql (object_history).
begin;

create table if not exists ops_records (
  id uuid primary key,
  event_id uuid not null references events(id) on delete cascade,
  kind text not null check (kind in ('availability','assignment_offer','credential','break_plan','resource_item','resource_kit','delivery_milestone','maintenance_signal','substitution','resolution_option','stage_clear','prep_checklist','proposal','comment','task','exception','incident','tech_doc','display_register','template','notification','timing_rule','rehearsal_note','doc_ack','media_tech','script_block','department_label','show_info')),
  scope_kind text check (scope_kind in ('event','show','section','cue','department')),
  scope_id text,
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) <= 16000),
  state text check (state is null or length(state) <= 40),
  version integer not null default 1 check (version >= 1),
  created_by uuid,
  created_by_name text check (length(created_by_name) <= 120),
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  removed_at timestamptz,
  check ((scope_kind is null) = (scope_id is null))
);
create index if not exists ops_records_event_kind_idx on ops_records(event_id, kind, updated_at desc) where removed_at is null;
create index if not exists ops_records_scope_idx on ops_records(event_id, scope_kind, scope_id) where removed_at is null;
alter table ops_records enable row level security;
-- Members may read only records whose kind is event-visible. Everything else is served by the routes, which apply the per-kind visibility rules
-- (managers only, addressee). Writes are only through service-role routes.
drop policy if exists "members read event-visible ops_records" on ops_records;
create policy "members read event-visible ops_records" on ops_records for select to authenticated
  using (has_event_access(event_id) and kind in ('resource_item','resource_kit','delivery_milestone','maintenance_signal','substitution','resolution_option','stage_clear','prep_checklist','proposal','comment','task','exception','incident','display_register','template','timing_rule','rehearsal_note','doc_ack','media_tech','department_label','show_info'));  -- 'script_block' (operator-private blocks), sensitive 'tech_doc' rows and 'notification' have per-row visibility: all served by the routes, never by this policy.
revoke all on ops_records from anon;
revoke insert, update, delete on ops_records from authenticated;

create table if not exists notification_prefs (
  user_id uuid not null,
  event_id uuid not null references events(id) on delete cascade,
  quiet_start smallint check (quiet_start between 0 and 1439),
  quiet_end smallint check (quiet_end between 0 and 1439),
  timezone text check (length(timezone) <= 64),
  escalate_after_minutes smallint check (escalate_after_minutes between 1 and 240),
  updated_at timestamptz not null default now(),
  primary key (user_id, event_id)
);
alter table notification_prefs enable row level security;
drop policy if exists "own notification_prefs" on notification_prefs;
create policy "own notification_prefs" on notification_prefs for select to authenticated using (user_id = auth.uid());
revoke all on notification_prefs from anon;
revoke insert, update, delete on notification_prefs from authenticated;

-- R1 F3 backstops: the limits that ARE "at most one" are also unique partial indexes, so even a writer that skipped the function above cannot create two. (A limit of several, such as five
-- options per shortage or N seats, cannot be an index; those rely on the function and on the application's count check, and are listed as such in the handoff.)
create unique index if not exists ops_records_one_show_info on ops_records (event_id, (data ->> 'showId')) where kind = 'show_info' and removed_at is null;
create unique index if not exists ops_records_one_timing_rule on ops_records (event_id, (data ->> 'cueId')) where kind = 'timing_rule' and removed_at is null;
create unique index if not exists ops_records_one_doc_ack on ops_records (event_id, (data ->> 'docId'), (data ->> 'version'), (data ->> 'userId')) where kind = 'doc_ack' and removed_at is null;
create unique index if not exists ops_records_one_chosen_option on ops_records (event_id, (data ->> 'requirementId')) where kind = 'resolution_option' and state = 'chosen' and removed_at is null;

-- R1 F3: one atomic decision for a limit shared by several records (seats on a requirement; one chosen option per shortage). Serialised on (event, kind, group) in one
-- transaction: the version check, the count of records already holding the limit and the state change are one step, so two decisions for the last seat cannot both succeed.
-- Service role only. The application refuses (never falls back to an ordinary update) when it is not installed.
create or replace function ops_claim_exclusive(p_event_id uuid, p_id uuid, p_version integer, p_to text, p_user uuid, p_kind text, p_group_field text, p_group_key text, p_capacity integer, p_counted text[], p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare rec ops_records%rowtype; taken integer;
begin
  if p_group_field <> 'requirementId' then raise exception 'unsupported group field'; end if;
  perform pg_advisory_xact_lock(hashtextextended('claim:' || p_event_id::text || ':' || p_kind || ':' || p_group_key, 0));
  select * into rec from ops_records where id = p_id and event_id = p_event_id and kind = p_kind and removed_at is null for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if rec.version <> p_version then return jsonb_build_object('status', 'conflict', 'row', to_jsonb(rec)); end if;
  select count(*) into taken from ops_records
    where event_id = p_event_id and kind = p_kind and removed_at is null and id <> p_id and data ->> p_group_field = p_group_key and state = any (p_counted);
  if taken >= p_capacity then return jsonb_build_object('status', 'full'); end if;
  update ops_records set state = p_to, version = version + 1, updated_by = p_user, updated_at = now() where id = p_id returning * into rec;
  return jsonb_build_object('status', 'ok', 'row', to_jsonb(rec));
end $$;
revoke all on function ops_claim_exclusive(uuid, uuid, integer, text, uuid, text, text, text, integer, text[], text) from public, anon, authenticated;
grant execute on function ops_claim_exclusive(uuid, uuid, integer, text, uuid, text, text, text, integer, text[], text) to service_role;

commit;
