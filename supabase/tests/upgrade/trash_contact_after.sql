-- KF-05 upgrade check, step 3 of 3. Run after trash_contact_before.sql and the KF-05 migration. Cleans up what step 1 seeded.
\set ON_ERROR_STOP on
do $$ declare x upg_ids%rowtype; r jsonb; snap jsonb; begin select * into x from upg_ids;
  -- 1. nothing that existed was changed by the upgrade
  if (select md5(snapshot::text) from program_trash where program_id = x.pa) is distinct from (select val from upg_before where label = 'legacy_snapshot') then raise exception 'the upgrade changed an existing snapshot'; end if;
  if (select presenter_contact from program_contacts where program_id = x.pc) is distinct from (select val from upg_before where label = 'live_contact') then raise exception 'the upgrade changed a live contact'; end if;
  if (select md5(string_agg(tablename || cmd || coalesce(qual, '') || coalesce(with_check, ''), '|' order by tablename, policyname)) from pg_policies where tablename in ('program_trash', 'program_contacts')) is distinct from (select val from upg_before where label = 'policies') then raise exception 'the upgrade changed an access policy on the snapshot or contact tables'; end if;
  if (select md5(string_agg(grantee || privilege_type || table_name, '|' order by table_name, grantee, privilege_type)) from information_schema.role_table_grants where table_name in ('program_trash', 'program_contacts')) is distinct from (select val from upg_before where label = 'table_privs') then raise exception 'the upgrade changed a table privilege on the snapshot or contact tables'; end if;
  -- 2. an OLD snapshot has no contact and the upgrade does not invent one; it is still restorable (as the app does it) and does not touch the contact table
  if (select val from upg_before where label = 'legacy_snapshot_has_contact') <> 'false' then raise exception 'precondition: the legacy snapshot had a contact'; end if;
  select snapshot into snap from program_trash where program_id = x.pa;
  r := restore_program_from_trash((select id from program_trash where program_id = x.pa and restored_at is null), x.ev, x.owner_u);
  if r->>'status' <> 'restored' then raise exception 'an old snapshot could not be restored after the upgrade: %', r; end if;
  if (select version from programs where id = x.pa) <> (snap->>'version')::int + 1 then raise exception 'an old snapshot restored at the wrong version'; end if;
  if exists (select 1 from program_contacts where program_id = x.pa) then raise exception 'a contact appeared for an old snapshot'; end if;
  -- 3. the new behaviour works on data that existed before the upgrade: a live cue with a contact is deleted and keeps it
  r := delete_program_to_trash(x.pc, x.ev, x.owner_u, 'Owner');
  if r->>'status' <> 'ok' then raise exception 'delete after upgrade: %', r; end if;
  if (select snapshot->>'presenter_contact' from program_trash where program_id = x.pc) is distinct from x.contact_c then raise exception 'a cue that predates the upgrade lost its contact when deleted'; end if;
  -- 4. the new functions are still callable by the service role only
  if has_function_privilege('anon', 'delete_program_to_trash(uuid,uuid,uuid,text)', 'execute') or has_function_privilege('authenticated', 'delete_program_to_trash(uuid,uuid,uuid,text)', 'execute')
     or has_function_privilege('anon', 'restore_program_from_trash(uuid,uuid,uuid)', 'execute') or has_function_privilege('authenticated', 'restore_program_from_trash(uuid,uuid,uuid)', 'execute')
     or has_function_privilege('anon', 'ops_delete_cues(uuid,uuid,text,jsonb)', 'execute') or has_function_privilege('authenticated', 'ops_delete_cues(uuid,uuid,text,jsonb)', 'execute') then raise exception 'a signed-in role can call a delete function'; end if;
  -- 5. clean up exactly what step 1 created, and prove the event's removal takes its snapshots and contacts with it
  delete from events where id = x.ev;
  if exists (select 1 from program_trash where event_id = x.ev) or exists (select 1 from program_contacts where event_id = x.ev) then raise exception 'event deletion left snapshots or contacts'; end if;
  delete from auth.users where id = x.owner_u;
end $$;
drop table upg_before; drop table upg_ids;
\echo KF-05 upgrade checks passed
