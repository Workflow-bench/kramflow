-- Release access hardening: run on a disposable database. Everything is rolled back.
\set ON_ERROR_STOP on
begin;
create temp table t as select gen_random_uuid() owner_id, gen_random_uuid() member_id, gen_random_uuid() ev;
grant select on t to public;
insert into auth.users (id, instance_id, aud, role, email)
  select x.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'zz-hard-' || x.id || '@example.invalid' from t, lateral (values (t.owner_id), (t.member_id)) x(id);
insert into events (id, owner_id, name) select ev, owner_id, 'ZZ hardening' from t;
insert into event_collaborators (event_id, user_id, role, status, invited_email) select ev, member_id, 'editor', 'pending', 'zz@example.invalid' from t;

do $$
declare x t%rowtype; n integer; f record;
begin
  select * into x from t;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', x.member_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', x.member_id::text, true);
  set local role authenticated;
  assert not has_event_access(x.ev), 'a pending membership grants access';
  assert (select count(*) from events where id = x.ev) = 0, 'pending member reads the event';
  reset role;
  update event_collaborators set status = 'accepted' where event_id = x.ev;
  set local role authenticated;
  assert has_event_access(x.ev) and (select count(*) from events where id = x.ev) = 1, 'accepted member lost access';
  reset role;
  for f in select p.oid, p.oid::regprocedure::text sig from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('acknowledge_broadcast', 'bulk_move_programs_to_partition', 'bulk_update_programs', 'delete_program', 'insert_program_into_partition', 'move_program', 'replace_session_programs', 'swap_program_order') loop
    assert not has_function_privilege('anon', f.oid, 'execute') and not has_function_privilege('authenticated', f.oid, 'execute') and has_function_privilege('service_role', f.oid, 'execute'), 'grants ' || f.sig;
  end loop;
  select count(*) into n from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated') and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER');
  assert n = 0, n || ' browser-role truncate/references/trigger grants remain';
  assert (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('bulk_move_programs_to_partition', 'auditoriums_event_is_fixed') and proconfig is null) = 0, 'mutable search_path';
  raise notice 'release access hardening ok';
end $$;
rollback;
