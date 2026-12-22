-- KF-05 upgrade check, step 1 of 3. Run on a database built from every migration EXCEPT 20261220090000_trash_keeps_presenter_contact.sql (an existing schema with real data).
-- Seeds data the way the previous release left it, including a Deleted-cues snapshot made by the OLD group delete (which lost the presenter contact). Commits; trash_contact_after.sql checks it.
\set ON_ERROR_STOP on
create table upg_ids as select '0a0a0a0a-0000-4000-8000-000000000001'::uuid owner_u, '0a0a0a0a-0000-4000-8000-000000000002'::uuid ev, '0a0a0a0a-0000-4000-8000-0000000000a1'::uuid pa, '0a0a0a0a-0000-4000-8000-0000000000b1'::uuid pb, '0a0a0a0a-0000-4000-8000-0000000000c1'::uuid pc, 'upgrade-contact@example.test'::text contact_c;
create table upg_before (label text primary key, val text);
insert into auth.users (id, instance_id, aud, role, email) select owner_u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'upg-owner@example.invalid' from upg_ids;
insert into events (id, owner_id, name) select ev, owner_u, 'KF05 upgrade' from upg_ids;
insert into sessions (id, sheet_name, event_name, day_label, session_label, event_id) select 'kf05-upg-s', 's', 'e', 'Day 1', 'Main', ev from upg_ids;
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select pa, 1, 'kf05-upg-s', 'Deleted before the upgrade', ev, 'old-contact@example.test' from upg_ids;
insert into programs (id, sort_order, session_id, name, event_id) select pb, 2, 'kf05-upg-s', 'Plain cue', ev from upg_ids;
insert into programs (id, sort_order, session_id, name, event_id, presenter_contact) select pc, 3, 'kf05-upg-s', 'Still live', ev, contact_c from upg_ids;
-- The OLD group delete: its snapshot is to_jsonb(row), where the contact is already null, so it carries no contact.
select ops_delete_cues(ev, owner_u, 'Owner', jsonb_build_object(pa::text, (select version from programs where id = pa))) from upg_ids;
insert into upg_before select 'legacy_snapshot', md5(snapshot::text) from program_trash where program_id = (select pa from upg_ids);
insert into upg_before select 'legacy_snapshot_has_contact', (snapshot ? 'presenter_contact' and snapshot->>'presenter_contact' is not null)::text from program_trash where program_id = (select pa from upg_ids);
insert into upg_before select 'live_contact', presenter_contact from program_contacts where program_id = (select pc from upg_ids);
insert into upg_before select 'policies', md5(string_agg(tablename || cmd || coalesce(qual, '') || coalesce(with_check, ''), '|' order by tablename, policyname)) from pg_policies where tablename in ('program_trash', 'program_contacts');
insert into upg_before select 'table_privs', md5(string_agg(grantee || privilege_type || table_name, '|' order by table_name, grantee, privilege_type)) from information_schema.role_table_grants where table_name in ('program_trash', 'program_contacts');
\echo upgrade seed done (before the KF-05 migration)
