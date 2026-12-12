-- ============================================================================
-- Release enablement reconciliation (2026-12-12). Idempotent; no row, table, column, policy or function is dropped and no data changes.
--
-- The hosted project received the later access hardening (20261209090000_event_delete_transfer_safety and
-- 20261210090000_release_access_hardening) BEFORE twelve earlier feature migrations (plan_issues … fix_transfer_event_owner) were
-- applied there. Applied afterwards, those older files would leave two things the hardening had already removed:
--   1. 20261109090000_fix_transfer_event_owner grants service_role EXECUTE on the superseded transfer_event_owner(uuid, uuid, uuid);
--      20261209090000 revoked it (owners now transfer through transfer_event_owner_checked). Revoke it again.
--   2. Tables created by those files carry the default browser-role privileges TRUNCATE, REFERENCES, TRIGGER and MAINTAIN, which
--      20261210090000 removes from every public table. Apply the same rule again: browser roles keep exactly the row privileges they
--      already have (row level security governs those), nothing else.
-- On a database built from the full migration chain in order, both steps are no-ops.
-- ============================================================================
begin;

do $$
begin
  if to_regprocedure('public.transfer_event_owner(uuid, uuid, uuid)') is not null then
    revoke all on function public.transfer_event_owner(uuid, uuid, uuid) from public, anon, authenticated, service_role;
  end if;
end $$;

do $$
declare f record;
begin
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
