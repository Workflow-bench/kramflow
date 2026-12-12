-- ============================================================================
-- Release gate: forward access hardening. Additive/idempotent; no row, table or policy is dropped and no data changes.
--
--   1. has_event_access() requires an ACCEPTED membership, like is_event_member() and has_event_edit_access() already do.
--   2. Writer functions that only the server calls (service role) are no longer executable by anon or signed-in
--      browser clients. They are SECURITY INVOKER and the tables have no browser write policy, so this removes surface,
--      not a working feature.
--   3. Browser roles lose the table privileges that row level security does not govern (TRUNCATE, REFERENCES, TRIGGER,
--      MAINTAIN).
--   4. The two functions the database advisor reports with a mutable search_path get a fixed one.
-- Function and table grants are applied only to objects that exist, so the file fits both the hosted and full schemas.
-- ============================================================================
begin;

create or replace function has_event_access(p_event_id uuid)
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
          where c.event_id = e.id and c.user_id = auth.uid() and c.status = 'accepted'
        )
      )
  );
$$;

do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('acknowledge_broadcast', 'bulk_move_programs_to_partition', 'bulk_update_programs', 'delete_program',
                         'insert_program_into_partition', 'move_program', 'replace_session_programs', 'swap_program_order',
                         'auditoriums_event_is_fixed', 'auditoriums_no_edit_when_deleted', 'readiness_assertions_append_only')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;

  for f in
    select p.oid::regprocedure as sig from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname in ('bulk_move_programs_to_partition', 'auditoriums_event_is_fixed')
  loop
    execute format('alter function %s set search_path = public', f.sig);
  end loop;

  -- Keep exactly the row privileges each browser role already has (RLS governs those); everything else goes.
  for f in select c.oid, format('public.%I', c.relname) as sig, r.rolname from pg_class c cross join (values ('anon'), ('authenticated')) r(rolname)
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') loop
    declare keep text;
    begin
      select string_agg(p.priv, ', ') into keep from (values ('select'), ('insert'), ('update'), ('delete')) p(priv) where has_table_privilege(f.rolname, f.oid, p.priv);
      execute format('revoke all on table %s from %I', f.sig, f.rolname);
      if keep is not null then execute format('grant %s on table %s to %I', keep, f.sig, f.rolname); end if;
    end;
  end loop;
end $$;

commit;
