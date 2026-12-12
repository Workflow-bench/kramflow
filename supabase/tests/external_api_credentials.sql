-- Settings 07: regression for the External API credential lifecycle. Single session, ROLLED BACK. Run on an isolated database that has
-- 20260909091742_integration_credentials.sql and 20261118090000_external_api_credentials_lifecycle.sql applied:  psql -v ON_ERROR_STOP=1 -f supabase/tests/external_api_credentials.sql
-- The two-session lock races are in the QA handoff script (they need two real connections); this file proves the rules, the replay contract and the rights.
begin;
do $$
declare
  ev uuid := gen_random_uuid(); ev2 uuid := gen_random_uuid(); owner uuid; r jsonb; r2 jsonb; legacy uuid := gen_random_uuid();
  a1 uuid := gen_random_uuid(); a2 uuid := gen_random_uuid(); a3 uuid := gen_random_uuid(); a4 uuid := gen_random_uuid();
  h1 text := repeat('a', 64); h2 text := repeat('b', 64); h3 text := repeat('c', 64); h4 text := repeat('d', 64); hl text := repeat('e', 64);
  cid uuid; v int; rid uuid; declare_marker text;
  a5 uuid := gen_random_uuid(); a6 uuid := gen_random_uuid(); a7 uuid := gen_random_uuid(); a8 uuid := gen_random_uuid(); a9 uuid := gen_random_uuid(); a4b uuid;
  hi1 text := repeat('1', 64); hi2 text := repeat('2', 64); hi3 text := repeat('5', 64); hi4 text := repeat('6', 64); hi5 text := repeat('8', 64); hi6 text := repeat('9', 64); hi7 text := repeat('0', 64);
begin
  select id into owner from auth.users order by created_at limit 1;
  insert into events(id, owner_id, name, event_date, timezone) values (ev, owner, 'ZZ external api sql', '2026-11-18', 'UTC'), (ev2, owner, 'ZZ external api sql other', '2026-11-18', 'UTC');

  -- create: read-only, attempt-stable, label-validated, expiry counted on the database clock
  r := integration_credential_create(ev, owner, a1, '  Stage Deck  ', h1, 30);
  assert r->>'status' = 'ok', 'create ok';
  assert (r->'credential'->>'label') = 'Stage Deck', 'label trimmed';
  assert (r->'credential'->'scopes') = '["state:read"]'::jsonb, 'read-only scope';
  assert (r->'credential'->>'version')::int = 1 and (r->'credential'->>'revoked_at') is null, 'version 1, active';
  assert (r->'credential'->>'expires_at')::timestamptz between now() + interval '29 days' and now() + interval '31 days', 'expiry from DB clock';
  cid := (r->'credential'->>'id')::uuid;
  assert not (r::text like '%' || h1 || '%'), 'the digest is not returned';
  r2 := integration_credential_create(ev, owner, a1, 'Stage Deck', h2, 30);
  assert r2->>'status' = 'replay' and (r2->'credential'->>'id')::uuid = cid, 'same attempt is a replay of the same credential';
  assert (select count(*) from integration_credentials where event_id = ev) = 1, 'a replay adds no row';
  assert integration_credential_create(ev, owner, a1, 'Different', h2, 30)->>'status' = 'conflict', 'same attempt, different body is a conflict';
  assert integration_credential_create(ev, owner, a2, '', h2, null)->>'status' = 'invalid_label', 'empty label';
  assert integration_credential_create(ev, owner, a2, repeat('x', 81), h2, null)->>'status' = 'invalid_label', 'label too long';
  assert integration_credential_create(ev, owner, a2, E'bad\nlabel', h2, null)->>'status' = 'invalid_label', 'control characters';
  assert integration_credential_create(ev, owner, a2, 'x', h2, 0)->>'status' = 'invalid_expiry', 'zero days';
  assert integration_credential_create(ev, owner, a2, 'x', h2, 400)->>'status' = 'invalid_expiry', 'too many days';
  assert integration_credential_create(ev, owner, a2, 'x', 'short', null)->>'status' = 'invalid', 'bad digest';
  r := integration_credential_create(ev, owner, a2, 'No expiry', h2, null);
  assert r->>'status' = 'ok' and (r->'credential'->>'expires_at') is null, 'explicit no-expiry';

  -- no path can create or broaden a control credential
  begin insert into integration_credentials(event_id, label, token_hash, scopes) values (ev, 'x', repeat('f', 64), array['state:read','live:control']); assert false, 'control insert must fail'; exception when check_violation then null; end;
  begin insert into integration_credentials(event_id, label, token_hash, scopes) values (ev, 'x', repeat('f', 64), array['nope']); assert false, 'unknown scope must fail'; exception when check_violation then null; end;
  begin update integration_credentials set scopes = array['state:read','live:control'] where id = cid; assert false, 'broadening must fail'; exception when check_violation then null; end;
  assert (select column_default from information_schema.columns where table_name = 'integration_credentials' and column_name = 'scopes') like '%state:read%' and (select column_default from information_schema.columns where table_name = 'integration_credentials' and column_name = 'scopes') not like '%live:control%', 'default scope has no control';

  -- authentication: database clock, event, scope, revoked
  assert integration_credential_authenticate(h1, ev, 'state:read')->>'status' = 'ok', 'auth ok';
  assert integration_credential_authenticate(h1, ev2, 'state:read')->>'status' = 'denied', 'wrong event denied';
  assert integration_credential_authenticate(h1, ev, 'live:control')->>'status' = 'denied', 'wrong scope denied';
  assert integration_credential_authenticate(repeat('9', 64), ev, 'state:read')->>'status' = 'denied', 'unknown denied';
  assert integration_credential_authenticate('x', ev, 'state:read')->>'status' = 'denied', 'malformed denied';
  update integration_credentials set expires_at = now() - interval '1 second' where id = cid;
  assert integration_credential_authenticate(h1, ev, 'state:read')->>'status' = 'denied', 'expired denied';
  update integration_credentials set expires_at = now() + interval '1 day' where id = cid;

  -- last use: written once, then bounded to one write a minute
  assert (select last_used_at from integration_credentials where id = cid) is null, 'never used';
  perform integration_credential_touch(cid);
  assert (select last_used_at from integration_credentials where id = cid) is not null, 'touch wrote';
  update integration_credentials set last_used_at = now() - interval '10 seconds' where id = cid;
  perform integration_credential_touch(cid);
  assert (select last_used_at from integration_credentials where id = cid) < now() - interval '5 seconds', 'touch is bounded to once a minute';

  -- rename: version-fenced, never changes scopes
  r := integration_credential_rename(ev, cid, 1, 'Stage Deck 2');
  assert r->>'status' = 'ok' and (r->'credential'->>'version')::int = 2 and (r->'credential'->'scopes') = '["state:read"]'::jsonb, 'rename bumps version';
  assert integration_credential_rename(ev, cid, 1, 'late')->>'status' = 'stale', 'rename at an old version is stale';
  assert integration_credential_rename(ev2, cid, 2, 'other event')->>'status' = 'not_found', 'another event cannot rename it';

  -- rotate: atomic, version-fenced, scopes unchanged, repeat-safe
  assert integration_credential_rotate(ev, owner, cid, 1, a3, h3)->>'status' = 'stale', 'rotate at an old version is stale';
  assert (select count(*) from integration_credentials where event_id = ev) = 2, 'a stale rotate inserts nothing';
  r := integration_credential_rotate(ev, owner, cid, 2, a3, h3);
  assert r->>'status' = 'ok', 'rotate ok';
  rid := (r->'credential'->>'id')::uuid;
  assert (r->'credential'->'scopes') = '["state:read"]'::jsonb and (r->'credential'->>'label') = 'Stage Deck 2', 'replacement keeps label and scopes';
  assert (r->'previous'->>'revoked_at') is not null and (r->'previous'->>'replaced_by')::uuid = rid, 'previous revoked in the same transaction';
  assert integration_credential_authenticate(h1, ev, 'state:read')->>'status' = 'denied', 'old key stops';
  assert integration_credential_authenticate(h3, ev, 'state:read')->>'status' = 'ok', 'new key works';
  r2 := integration_credential_rotate(ev, owner, cid, 2, a3, h4);
  assert r2->>'status' = 'replay' and (r2->'credential'->>'id')::uuid = rid, 'same attempt is a replay';
  assert (select count(*) from integration_credentials where event_id = ev) = 3, 'a replay mints nothing';
  assert integration_credential_authenticate(h4, ev, 'state:read')->>'status' = 'denied', 'a replay never installs the second digest';
  assert integration_credential_rotate(ev, owner, cid, 3, a4, h4)->>'status' = 'revoked', 'a revoked credential cannot be rotated into new access';
  assert integration_credential_rotate(ev, owner, rid, 1, a3, h4)->>'status' = 'conflict', 'an attempt used for another credential is a conflict';

  -- revoke: version-fenced, honest when already revoked
  assert integration_credential_revoke(ev, rid, 99)->>'status' = 'stale', 'revoke at the wrong version is stale';
  assert (select revoked_at from integration_credentials where id = rid) is null, 'a stale revoke changes nothing';
  r := integration_credential_revoke(ev, rid, 1);
  assert r->>'status' = 'ok' and (r->'credential'->>'revoked_at') is not null and (r->'credential'->>'version')::int = 2, 'revoked';
  assert integration_credential_revoke(ev, rid, 1)->>'status' = 'already_revoked', 'repeat is reported as already revoked';
  assert integration_credential_revoke(ev2, rid, 2)->>'status' = 'not_found', 'another event cannot revoke it';
  assert integration_credential_authenticate(h3, ev, 'state:read')->>'status' = 'denied', 'revoked key stops';
  assert integration_credential_rename(ev, rid, 2, 'x')->>'status' = 'revoked', 'a revoked credential cannot be renamed';

  -- a legacy control-capable credential stays revocable and is never rotatable or newly authorised for control through these functions
  alter table integration_credentials disable trigger integration_credentials_guard_trg;
  insert into integration_credentials(id, event_id, label, token_hash, scopes) values (legacy, ev, 'LEGACY', hl, array['state:read','live:control']);
  alter table integration_credentials enable trigger integration_credentials_guard_trg;
  assert integration_credential_rotate(ev, owner, legacy, 1, gen_random_uuid(), repeat('7', 64))->>'status' = 'not_rotatable', 'legacy control credential is not rotatable';
  assert integration_credential_revoke(ev, legacy, 1)->>'status' = 'ok', 'legacy control credential is revocable';

  -- R1: the replay contract binds the whole frozen intent. A changed lifetime or label is a conflict that changes nothing; an unchanged repeat is a replay that never installs the retry digest.
    r := integration_credential_create(ev, owner, a5, 'Intent key', hi1, 365);
  assert r->>'status' = 'ok' and (r->'credential'->'intent') = '{"kind":"create","label":"Intent key","expiresInDays":365}'::jsonb, 'intent stored';
  assert (r->'credential'->>'event_id')::uuid = ev and (r->'credential'->>'attempt_id')::uuid = a5, 'credential json carries event and attempt';
  assert round(extract(epoch from ((r->'credential'->>'expires_at')::timestamptz - (r->'credential'->>'created_at')::timestamptz)) / 86400) = 365, 'lifetime is exactly the intent, on the database clock';
  assert integration_credential_create(ev, owner, a5, 'Intent key', hi2, 30)->>'status' = 'conflict', 'changed lifetime (365 -> 30) is a conflict';
  assert integration_credential_create(ev, owner, a5, 'Intent key', hi2, null)->>'status' = 'conflict', 'changed lifetime (365 -> no expiry) is a conflict';
  assert integration_credential_create(ev, owner, a5, 'Intent key', hi2, 90)->>'status' = 'conflict', 'changed lifetime (365 -> 90) is a conflict';
  assert (select count(*) from integration_credentials where event_id = ev and attempt_id = a5) = 1, 'a conflict adds no row';
  assert integration_credential_authenticate(hi2, ev, 'state:read')->>'status' = 'denied', 'a conflicting retry never installs its digest';
  assert integration_credential_create(ev, owner, a5, 'Intent key', hi2, 365)->>'status' = 'replay', 'identical intent replays';
  assert integration_credential_authenticate(hi2, ev, 'state:read')->>'status' = 'denied' and integration_credential_authenticate(hi1, ev, 'state:read')->>'status' = 'ok', 'a replay keeps the stored digest only';
  -- a later rename changes the mutable label but not the frozen intent: the original request still replays, a request for the renamed label does not
  perform integration_credential_rename(ev, (select id from integration_credentials where attempt_id = a5), 1, 'Renamed after');
  assert integration_credential_create(ev, owner, a5, 'Intent key', hi2, 365)->>'status' = 'replay', 'replay still matches the ORIGINAL request after a rename';
  assert integration_credential_create(ev, owner, a5, 'Renamed after', hi2, 365)->>'status' = 'conflict', 'the renamed label is not the original intent';
  assert (select intent from integration_credentials where attempt_id = a5) = '{"kind":"create","label":"Intent key","expiresInDays":365}'::jsonb, 'intent is unchanged by rename';
  begin update integration_credentials set intent = '{}'::jsonb where attempt_id = a5; assert false, 'intent is write-once'; exception when check_violation then null; end;
  begin update integration_credentials set attempt_id = gen_random_uuid() where attempt_id = a5; assert false, 'attempt id is write-once'; exception when check_violation then null; end;
  -- explicit no-expiry, 30, 90, 180 and 365 stay distinct, and rotation keeps the original expiry including null
  r := integration_credential_create(ev, owner, a6, 'No expiry key', hi3, null);
  assert (r->'credential'->>'expires_at') is null, 'no-expiry stays null';
  r2 := integration_credential_rotate(ev, owner, (r->'credential'->>'id')::uuid, 1, a7, hi4);
  assert r2->>'status' = 'ok' and (r2->'credential'->>'expires_at') is null and (r2->'previous'->>'expires_at') is null, 'rotation preserves explicit no-expiry';
  assert (r2->'credential'->'intent') = jsonb_build_object('kind','rotate','from',(r->'credential'->>'id'),'version',1), 'rotate intent stored';
  assert integration_credential_rotate(ev, owner, (r->'credential'->>'id')::uuid, 2, a7, hi5)->>'status' = 'conflict', 'same attempt, different confirmed version is a conflict (not a replay)';
  assert integration_credential_rotate(ev, owner, (r->'credential'->>'id')::uuid, 1, a7, hi5)->>'status' = 'replay', 'same attempt and version replays';
  assert (select count(*) from integration_credentials where rotated_from = (r->'credential'->>'id')::uuid) = 1, 'no extra replacement';
  r := integration_credential_create(ev, owner, a8, 'Thirty', hi6, 30);
  r2 := integration_credential_rotate(ev, owner, (r->'credential'->>'id')::uuid, 1, a9, hi7);
  assert (r2->'credential'->>'expires_at')::timestamptz = (r2->'previous'->>'expires_at')::timestamptz, 'rotation preserves a dated expiry exactly';
  -- a row written by the earlier function (no intent) cannot be proven: repeat is a conflict, never a replay
  alter table integration_credentials disable trigger integration_credentials_guard_trg;
  insert into integration_credentials(event_id, label, token_hash, scopes, attempt_id) values (ev, 'Pre R1', repeat('4', 64), array['state:read'], a4);
  alter table integration_credentials enable trigger integration_credentials_guard_trg;
  assert integration_credential_create(ev, owner, a4, 'Pre R1', repeat('3', 64), null)->>'status' = 'conflict', 'a row with no stored intent cannot be replayed';

  -- a limit on active credentials per event
  for i in 1..30 loop perform integration_credential_create(ev2, owner, gen_random_uuid(), 'k' || i, md5(i::text) || md5((i + 100)::text), null); end loop;
  assert (select count(*) from integration_credentials where event_id = ev2 and revoked_at is null) = 25, 'at most 25 active per event';
  assert integration_credential_create(ev2, owner, gen_random_uuid(), 'one more', repeat('1', 64), null)->>'status' = 'limit', 'limit reported';
end $$;

-- rights: only the service role reaches the table or the functions
do $$
declare f text;
begin
  foreach f in array array['integration_credential_create(uuid,uuid,uuid,text,text,integer)','integration_credential_rotate(uuid,uuid,uuid,integer,uuid,text)','integration_credential_revoke(uuid,uuid,integer)','integration_credential_rename(uuid,uuid,integer,text)','integration_credential_authenticate(text,uuid,text)','integration_credential_touch(uuid)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon must not execute ' || f;
    assert not has_function_privilege('authenticated', f, 'execute'), 'authenticated must not execute ' || f;
    assert has_function_privilege('service_role', f, 'execute'), 'service_role executes ' || f;
    assert (select prosecdef from pg_proc where oid = f::regprocedure), f || ' is security definer';
    assert (select proconfig::text from pg_proc where oid = f::regprocedure) like '%search_path=public%', f || ' pins search_path';
  end loop;
  assert (select relrowsecurity from pg_class where relname = 'integration_credentials'), 'RLS stays on';
  assert not has_table_privilege('anon', 'integration_credentials', 'select'), 'anon cannot read credentials';
  assert not has_table_privilege('authenticated', 'integration_credentials', 'select'), 'authenticated cannot read credentials';
  assert not has_table_privilege('authenticated', 'integration_credentials', 'insert'), 'authenticated cannot create credentials';
  assert not has_table_privilege('authenticated', 'integration_credentials', 'update'), 'authenticated cannot revoke credentials';
  assert not has_column_privilege('authenticated', 'integration_credentials', 'token_hash', 'select'), 'authenticated cannot read digests';
  assert not has_column_privilege('anon', 'integration_credentials', 'token_hash', 'select'), 'anon cannot read digests';
end $$;
rollback;
select 'external_api_credentials: ALL ASSERTIONS PASSED';
