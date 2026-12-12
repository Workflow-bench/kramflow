-- ============================================================================
-- Planning foundation and secure data delivery.
-- Inventory KF-015/016/017/018/020/021/115/117/120/121/286/287/288/291.
--
-- PREPARED, NOT APPLIED. Reviewable only. Applying a migration to a hosted
-- project needs separate explicit authorization, and nothing in this file has
-- been run against any database: the checks in supabase/tests/planning_foundation.sql
-- are UNRUN. Until it is applied every feature that needs a table below answers
-- 501 ("not enabled on this database yet") instead of pretending to work, and the
-- application reads/writes presenter contacts exactly as before (the column).
--
-- Contents
--   1. program_contacts      presenter contact moved to a RESTRICTED table. A trigger keeps writers unchanged:
--                            any insert/update that sets programs.presenter_contact stores it in
--                            program_contacts and nulls it on the row, so the row (and every realtime payload
--                            built from it) never carries it. Readable by editors/owners only.
--   2. share_links.audience   'public' (default) | 'backstage'. Only a backstage link may show contacts.
--   3. runs                  one execution of a show, pinned to the plan it follows.
--   4. plan_acknowledgements  per person, per issue: delivered / opened / acknowledged.
--   5. plan_issues approval   who approved a critical amendment, on the issue row (insert-only; the immutability
--                            trigger still forbids updates).
--   6. record_lineage        where a duplicated record came from.
--   7. archive / cancel      columns on sessions and programs. History is preserved; nothing is deleted.
--   8. events.time_format    '12h' | '24h'.
--   9. event_member_scopes   scoped capability grants (role preset + scope + optional narrowing).
--  10. owner transfer        transfer_event_owner(): one transaction, refuses a non-member target.
--  Additive. No existing table is dropped. Existing function bodies are not changed.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 0. Who may edit (owner or an editor collaborator). has_event_access() already
--    covers viewers; contacts need the narrower check.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 1. program_contacts
-- ---------------------------------------------------------------------------
create table if not exists program_contacts (
  program_id uuid primary key,          -- no FK on purpose: the BEFORE trigger below writes it before the program row exists
  event_id uuid not null references events(id) on delete cascade,
  presenter_contact text not null check (length(presenter_contact) <= 200),
  updated_at timestamptz not null default now()
);
create index if not exists program_contacts_event_idx on program_contacts(event_id);

alter table program_contacts enable row level security;
drop policy if exists "editors read program_contacts" on program_contacts;
create policy "editors read program_contacts" on program_contacts for select to authenticated using (has_event_edit_access(event_id));
revoke all on program_contacts from anon;
revoke insert, update, delete on program_contacts from authenticated;

-- Move the contact off the row, atomically, whoever writes it (API routes, RPCs, imports).
create or replace function programs_move_contact()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.presenter_contact is not null and btrim(new.presenter_contact) <> '' then
    insert into program_contacts (program_id, event_id, presenter_contact, updated_at)
    values (new.id, new.event_id, left(btrim(new.presenter_contact), 200), now())
    on conflict (program_id) do update set presenter_contact = excluded.presenter_contact, updated_at = now();
  elsif tg_op = 'UPDATE' then
    -- The trigger is "update of presenter_contact", so it only fires when a writer put the column in its SET list.
    -- Writing null or blank there is an explicit clear: the restricted copy goes too, never lingers.
    delete from program_contacts where program_id = new.id;
  end if;
  new.presenter_contact := null;
  return new;
end;
$$;

drop trigger if exists programs_move_contact_trg on programs;
create trigger programs_move_contact_trg
  before insert or update of presenter_contact on programs
  for each row execute function programs_move_contact();

create or replace function programs_drop_contact()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from program_contacts where program_id = old.id;
  return old;
end;
$$;
drop trigger if exists programs_drop_contact_trg on programs;
create trigger programs_drop_contact_trg after delete on programs for each row execute function programs_drop_contact();

-- Never truncate silently: the restricted copy holds at most 200 characters, and the clear below removes the original.
-- If any existing contact is longer, stop the whole migration (nothing is applied) so the full text can be preserved and
-- reviewed first (see the enablement package: preserve-long-contacts.sql). Zero such rows is the normal case.
do $guard$
declare n integer;
begin
  select count(*) into n from programs where presenter_contact is not null and length(btrim(presenter_contact)) > 200;
  if n > 0 then
    raise exception 'planning_foundation refused: % program contact(s) are longer than 200 characters and would be cut. Preserve and review them first.', n
      using errcode = 'check_violation';
  end if;
end
$guard$;

-- Backfill (existing contacts) and clear the column. Realtime will emit one UPDATE per affected row: its payload has
-- the contact already nulled.
insert into program_contacts (program_id, event_id, presenter_contact)
select id, event_id, left(btrim(presenter_contact), 200) from programs
where presenter_contact is not null and btrim(presenter_contact) <> ''
on conflict (program_id) do nothing;
-- The clear below is a SET of presenter_contact (so it would fire the trigger, which treats null as "erase the restricted
-- copy"): the trigger is switched off for this one statement, inside this transaction, and back on straight after.
alter table programs disable trigger programs_move_contact_trg;
update programs set presenter_contact = null where presenter_contact is not null;
alter table programs enable trigger programs_move_contact_trg;

-- ---------------------------------------------------------------------------
-- 2. share link audience
-- ---------------------------------------------------------------------------
alter table share_links add column if not exists audience text not null default 'public' check (audience in ('public', 'backstage'));

-- ---------------------------------------------------------------------------
-- 3. runs
-- ---------------------------------------------------------------------------
create table if not exists runs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  show_id text not null references sessions(id) on delete restrict,  -- a show with runs cannot be hard-deleted; archive it
  kind text not null check (kind in ('rehearsal', 'live')),
  state text not null default 'running' check (state in ('planned', 'running', 'ended', 'aborted')),
  basis_kind text not null check (basis_kind in ('issue', 'draft')),
  basis_issue_id uuid,                        -- plan_issues.id when basis_kind = 'issue'
  basis_version_number integer,
  basis_hash text not null check (basis_hash ~ '^[0-9a-f]{64}$'),
  basis_snapshot jsonb not null,              -- the plan as it stood when the run started (the drift baseline)
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  started_by_user_id uuid,
  started_by_name text,
  check ((state in ('ended', 'aborted')) = (ended_at is not null))
);
create index if not exists runs_event_show_idx on runs(event_id, show_id, started_at desc);
-- At most one running LIVE run per show: starting twice returns the same run, never a second.
create unique index if not exists runs_one_running_live_idx on runs(show_id) where kind = 'live' and state = 'running';

alter table runs enable row level security;
drop policy if exists "event members read runs" on runs;
create policy "event members read runs" on runs for select to authenticated using (has_event_access(event_id));

-- ---------------------------------------------------------------------------
-- 4. acknowledgements
-- ---------------------------------------------------------------------------
create table if not exists plan_acknowledgements (
  event_id uuid not null references events(id) on delete cascade,
  issue_id uuid not null references plan_issues(id) on delete cascade,
  user_id uuid not null,
  state text not null check (state in ('delivered', 'opened', 'acknowledged')),
  delivered_at timestamptz not null default now(),
  opened_at timestamptz,
  acknowledged_at timestamptz,
  primary key (issue_id, user_id),
  check (state <> 'opened' or opened_at is not null),
  check (state <> 'acknowledged' or acknowledged_at is not null)
);
create index if not exists plan_acknowledgements_event_idx on plan_acknowledgements(event_id, issue_id);

alter table plan_acknowledgements enable row level security;
drop policy if exists "members read own acknowledgements" on plan_acknowledgements;
create policy "members read own acknowledgements" on plan_acknowledgements for select to authenticated using (user_id = auth.uid() and has_event_access(event_id));

-- ---------------------------------------------------------------------------
-- 5. critical-amendment approval, stored WITH the issue (insert only)
-- ---------------------------------------------------------------------------
alter table plan_issues add column if not exists approved_by_user_id uuid;
alter table plan_issues add column if not exists approved_by_name text;
alter table plan_issues add column if not exists approval_note text;
alter table plan_issues add column if not exists approval_summary jsonb;     -- what was reviewed: affected cues, roles, outputs, counts

-- ---------------------------------------------------------------------------
-- 6. lineage
-- ---------------------------------------------------------------------------
create table if not exists record_lineage (
  kind text not null check (kind in ('cue', 'section', 'show')),
  id uuid not null,
  source_id uuid not null,
  event_id uuid not null references events(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by_user_id uuid,
  primary key (kind, id),
  check (id <> source_id)
);
create index if not exists record_lineage_source_idx on record_lineage(event_id, kind, source_id);
alter table record_lineage enable row level security;
drop policy if exists "event members read lineage" on record_lineage;
create policy "event members read lineage" on record_lineage for select to authenticated using (has_event_access(event_id));

-- ---------------------------------------------------------------------------
-- 7. archive and cancel (history is kept; nothing here deletes)
-- ---------------------------------------------------------------------------
alter table sessions add column if not exists archived_at timestamptz;
alter table sessions add column if not exists archived_by_user_id uuid;
alter table sessions add column if not exists archive_reason text;
alter table sessions add column if not exists cancelled_at timestamptz;
alter table sessions add column if not exists cancel_reason text;
alter table programs add column if not exists cancelled_at timestamptz;
alter table programs add column if not exists cancel_reason text;
alter table sessions drop constraint if exists sessions_reason_len;
alter table sessions add constraint sessions_reason_len check (coalesce(length(archive_reason), 0) <= 500 and coalesce(length(cancel_reason), 0) <= 500);
alter table programs drop constraint if exists programs_reason_len;
alter table programs add constraint programs_reason_len check (coalesce(length(cancel_reason), 0) <= 500);

-- A cue that is no longer cancelled must not keep a cancellation reason, whoever writes it (R1 correction, KF-021).
-- The routes also write status and metadata together under the version check; this is the database backstop.
create or replace function programs_cancel_consistency()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from 'cut' then
    new.cancelled_at := null;
    new.cancel_reason := null;
  end if;
  return new;
end;
$$;
drop trigger if exists programs_cancel_consistency_trg on programs;
create trigger programs_cancel_consistency_trg
  before insert or update of status, cancelled_at, cancel_reason on programs
  for each row execute function programs_cancel_consistency();

-- ---------------------------------------------------------------------------
-- 8. time format
-- ---------------------------------------------------------------------------
alter table events add column if not exists time_format text not null default '12h' check (time_format in ('12h', '24h'));

-- ---------------------------------------------------------------------------
-- 9. scoped capability grants
-- ---------------------------------------------------------------------------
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
-- No policy: read and written only through the service role (lib/server/capabilities.ts).
revoke all on event_member_scopes from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 10. owner transfer: one transaction, target must already be a collaborator, the old owner stays as an editor
-- ---------------------------------------------------------------------------
create or replace function transfer_event_owner(p_event_id uuid, p_from uuid, p_to uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  cur uuid;
  from_email text;
begin
  select owner_id into cur from events where id = p_event_id for update;
  if cur is null then return jsonb_build_object('status', 'not_found'); end if;
  if cur <> p_from then return jsonb_build_object('status', 'not_owner'); end if;
  if p_to = p_from then return jsonb_build_object('status', 'same'); end if;
  if not exists (select 1 from event_collaborators where event_id = p_event_id and user_id = p_to and status = 'accepted') then
    return jsonb_build_object('status', 'target_not_member');
  end if;
  -- event_collaborators.invited_email is NOT NULL and is checked before ON CONFLICT can apply, so the old owner's
  -- email must come from the identity source (auth.users). Without one nothing is written: no placeholder, no null.
  select nullif(btrim(email), '') into from_email from auth.users where id = p_from;
  if from_email is null then return jsonb_build_object('status', 'owner_email_unavailable'); end if;
  update events set owner_id = p_to where id = p_event_id;
  delete from event_collaborators where event_id = p_event_id and user_id = p_to;
  insert into event_collaborators (event_id, user_id, role, status, accepted_at, invited_email)
    values (p_event_id, p_from, 'editor', 'accepted', now(), from_email)
    on conflict (event_id, user_id) do update set role = 'editor', status = 'accepted';
  return jsonb_build_object('status', 'transferred');
end;
$$;
revoke all on function transfer_event_owner(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function transfer_event_owner(uuid, uuid, uuid) to service_role;

commit;
