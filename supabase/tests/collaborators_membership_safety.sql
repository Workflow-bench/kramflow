-- Isolated database ONLY. Regression for 20261113090000_collaborators_membership_safety.sql. One transaction, rolled back. Needs three rows in auth.users (the QA stacks have them).
-- The two-session races (accept versus revoke/resend, role change versus removal, grant versus removal) need two sessions and are exercised by integration/run-membership-race.mjs next to this file's handoff.
begin;
do $$
declare
  u1 uuid; u2 uuid; u3 uuid;
  ev uuid := gen_random_uuid(); ev2 uuid := gen_random_uuid();
  sess text := 'zz-cm-' || substr(gen_random_uuid()::text, 1, 8);
  res jsonb; r2 jsonb; rid uuid; rid2 uuid; ver integer; n integer; tok text;
begin
  select id into u1 from auth.users order by created_at limit 1;
  select id into u2 from auth.users where id <> u1 order by created_at limit 1;
  select id into u3 from auth.users where id not in (u1, u2) order by created_at limit 1;
  if u3 is null then raise exception 'FAIL: need three auth.users rows'; end if;
  insert into events (id, owner_id, name) values (ev, u1, 'ZZ cm A'), (ev2, u1, 'ZZ cm B');
  insert into sessions (id, sheet_name, event_name, day_label, session_label, sort_order, event_id) values (sess, 'S', 'E', 'D', 'L', 1, ev);

  -- 1. invite: created, then a repeat REPLACES (new token, version bumped), the address is matched case-insensitively
  res := collab_invite(ev, 'Ada@Example.com', 'viewer', 'tok-1', now() + interval '14 days', u1);
  if res->>'status' <> 'created' or (res->'row'->>'version')::int <> 1 or res->'row' ? 'invite_token' then raise exception 'FAIL 1a: %', res; end if;
  rid := (res->'row'->>'id')::uuid;
  res := collab_invite(ev, 'ada@example.com', 'editor', 'tok-2', now() + interval '14 days', u1);
  if res->>'status' <> 'replaced' or (res->'row'->>'version')::int <> 2 or res->'row'->>'role' <> 'editor' or (res->'row'->>'id')::uuid <> rid then raise exception 'FAIL 1b: %', res; end if;
  select count(*) into n from event_collaborators where event_id = ev; if n <> 1 then raise exception 'FAIL 1c: repeat invite made a second row'; end if;
  if collab_invite(ev, 'x@example.com', 'owner', 't', now(), u1)->>'status' <> 'bad_role' then raise exception 'FAIL 1d: bad role accepted'; end if;

  -- 2. accept: the OLD token is gone after the replacement; wrong account; expired; then the real accept
  if collab_accept('tok-1', u2, 'ada@example.com')->>'status' <> 'not_found' then raise exception 'FAIL 2a: replaced token still accepted'; end if;
  if collab_accept('tok-2', u2, 'someone@else.com')->>'status' <> 'wrong_account' then raise exception 'FAIL 2b: wrong account accepted'; end if;
  update event_collaborators set invite_expires_at = now() - interval '1 minute' where id = rid;
  if collab_accept('tok-2', u2, 'ada@example.com')->>'status' <> 'expired' then raise exception 'FAIL 2c: expired invite accepted'; end if;
  update event_collaborators set invite_expires_at = now() + interval '1 day' where id = rid;
  -- a stale scoped grant left by an earlier membership must not come back with the new one
  insert into event_member_scopes (event_id, user_id, role_preset, scope_kind, scope_id) values (ev, u2, 'controller', 'event', ev::text);
  res := collab_accept('tok-2', u2, 'ADA@example.com');
  if res->>'status' <> 'accepted' or (res->>'stale_scopes_removed')::int <> 1 then raise exception 'FAIL 2d: %', res; end if;
  select count(*) into n from event_member_scopes where event_id = ev and user_id = u2; if n <> 0 then raise exception 'FAIL 2e: stale grant survived acceptance'; end if;
  if collab_accept('tok-2', u2, 'ada@example.com')->>'status' <> 'already_accepted' then raise exception 'FAIL 2f: second accept'; end if;
  select version into ver from event_collaborators where id = rid; if ver <> 3 then raise exception 'FAIL 2g: version % after accept', ver; end if;
  if collab_invite(ev, 'ada@example.com', 'viewer', 't3', now() + interval '1 day', u1)->>'status' <> 'already_member' then raise exception 'FAIL 2h: a member was invited again'; end if;

  -- 3. resend: stale baseline, accepted row, then a real resend (token swapped, version bumped, the old token dead)
  res := collab_invite(ev, 'bob@example.com', 'viewer', 'tok-b1', now() + interval '1 day', u1);
  rid2 := (res->'row'->>'id')::uuid;
  if collab_resend(ev, rid2, 99, 'tok-b2', now() + interval '1 day')->>'status' <> 'conflict' then raise exception 'FAIL 3a: stale resend applied'; end if;
  if collab_resend(ev, rid, 3, 'tok-x', now() + interval '1 day')->>'status' <> 'not_pending' then raise exception 'FAIL 3b: accepted row resent'; end if;
  if collab_resend(ev2, rid2, 1, 'tok-x', now() + interval '1 day')->>'status' <> 'not_found' then raise exception 'FAIL 3c: other event reached the row'; end if;
  res := collab_resend(ev, rid2, 1, 'tok-b2', now() + interval '1 day');
  if res->>'status' <> 'resent' or (res->'row'->>'version')::int <> 2 then raise exception 'FAIL 3d: %', res; end if;
  select invite_token into tok from event_collaborators where id = rid2; if tok <> 'tok-b2' then raise exception 'FAIL 3e: token not swapped'; end if;
  if collab_accept('tok-b1', u3, 'bob@example.com')->>'status' <> 'not_found' then raise exception 'FAIL 3f: the old link still works'; end if;

  -- 4. change role: stale, pending row, unchanged, changed
  if collab_change_role(ev, rid, 1, 'editor')->>'status' <> 'conflict' then raise exception 'FAIL 4a: stale role change applied'; end if;
  if collab_change_role(ev, rid2, 2, 'editor')->>'status' <> 'not_accepted' then raise exception 'FAIL 4b: pending row got a role change'; end if;
  if collab_change_role(ev, rid, 3, 'editor')->>'status' <> 'unchanged' then raise exception 'FAIL 4c: same role not reported as unchanged'; end if;
  select version into ver from event_collaborators where id = rid; if ver <> 3 then raise exception 'FAIL 4d: unchanged role bumped the version'; end if;
  res := collab_change_role(ev, rid, 3, 'viewer');
  if res->>'status' <> 'changed' or res->'row'->>'role' <> 'viewer' or (res->'row'->>'version')::int <> 4 then raise exception 'FAIL 4e: %', res; end if;
  if collab_change_role(ev, rid, 3, 'editor')->>'status' <> 'conflict' then raise exception 'FAIL 4f: second owner with a stale baseline applied'; end if;
  if collab_change_role(ev, rid, 4, 'admin')->>'status' <> 'bad_role' then raise exception 'FAIL 4g: bad role'; end if;

  -- 5. scoped grants: refusals first, then good ones
  if collab_grant_scope(ev, u3, 'controller', 'event', ev::text, null, u1)->>'status' <> 'not_member' then raise exception 'FAIL 5a: non-member granted'; end if;
  if collab_grant_scope(ev, u1, 'controller', 'event', ev::text, null, u1)->>'status' <> 'owner' then raise exception 'FAIL 5b: owner granted'; end if;
  if collab_grant_scope(ev, u2, 'controller', 'organization', 'org', null, u1)->>'status' <> 'unsupported_scope' then raise exception 'FAIL 5c: organization scope'; end if;
  if collab_grant_scope(ev, u2, 'controller', 'show', 'no-such-show', null, u1)->>'status' <> 'bad_target' then raise exception 'FAIL 5d: nonexistent show'; end if;
  if collab_grant_scope(ev2, u2, 'controller', 'event', ev2::text, null, u1)->>'status' <> 'not_member' then raise exception 'FAIL 5e: another event reached the member'; end if;
  if collab_grant_scope(ev, u2, 'controller', 'event', 'not-this-event', null, u1)->>'status' <> 'bad_target' then raise exception 'FAIL 5f: foreign event id'; end if;
  if collab_grant_scope(ev, u2, 'controller', 'department', 'Audio', null, u1)->>'status' <> 'bad_target' then raise exception 'FAIL 5g: nonexistent department'; end if;
  insert into requirements (id, event_id, kind, scope_level, title, criticality, department) values (gen_random_uuid(), ev, 'resource', 'event', 'Mixer', 'important', 'Audio');
  res := collab_grant_scope(ev, u2, 'controller', 'department', 'Audio', array['live.call'], u1);
  if res->>'status' <> 'granted' then raise exception 'FAIL 5h: %', res; end if;
  if collab_grant_scope(ev, u2, 'controller', 'department', 'Audio', array['live.call'], u1)->>'status' <> 'exists' then raise exception 'FAIL 5i: duplicate grant'; end if;
  if collab_grant_scope(ev, u2, 'observer', 'show', sess, null, u1)->>'status' <> 'granted' then raise exception 'FAIL 5j: show grant'; end if;
  select count(*) into n from event_member_scopes where event_id = ev and user_id = u2; if n <> 2 then raise exception 'FAIL 5k: % grants', n; end if;

  -- 6. remove: stale baseline refused; a real removal takes the member's grants with it in the same transaction; a pending row is revoked; gone is gone
  if collab_remove(ev, rid, 1)->>'status' <> 'conflict' then raise exception 'FAIL 6a: stale removal applied'; end if;
  res := collab_remove(ev, rid, 4);
  if res->>'status' <> 'removed' or res->>'was' <> 'accepted' or (res->>'scopes_removed')::int <> 2 then raise exception 'FAIL 6b: %', res; end if;
  select count(*) into n from event_member_scopes where event_id = ev and user_id = u2; if n <> 0 then raise exception 'FAIL 6c: grants outlived the member'; end if;
  if collab_remove(ev, rid, 4)->>'status' <> 'not_found' then raise exception 'FAIL 6d: removed twice'; end if;
  if collab_grant_scope(ev, u2, 'observer', 'event', ev::text, null, u1)->>'status' <> 'not_member' then raise exception 'FAIL 6e: grant after removal'; end if;
  res := collab_remove(ev, rid2, 2);
  if res->>'status' <> 'removed' or res->>'was' <> 'pending' or (res->>'scopes_removed')::int <> 0 then raise exception 'FAIL 6f: %', res; end if;
  if collab_accept('tok-b2', u3, 'bob@example.com')->>'status' <> 'not_found' then raise exception 'FAIL 6g: a revoked link still works'; end if;

  -- 7. a re-invitation after removal starts clean: no earlier role, no earlier grant
  res := collab_invite(ev, 'ada@example.com', 'viewer', 'tok-a9', now() + interval '1 day', u1);
  if res->>'status' <> 'created' or res->'row'->>'role' <> 'viewer' or (res->'row'->>'version')::int <> 1 then raise exception 'FAIL 7a: %', res; end if;
  select count(*) into n from event_member_scopes where event_id = ev and user_id = u2; if n <> 0 then raise exception 'FAIL 7b: old rights present for a new invitation'; end if;

  -- 8. rights: only the service role may call the functions
  if has_function_privilege('anon', 'collab_remove(uuid,uuid,integer)', 'execute') or has_function_privilege('authenticated', 'collab_remove(uuid,uuid,integer)', 'execute')
     or has_function_privilege('authenticated', 'collab_accept(text,uuid,text)', 'execute') or has_function_privilege('authenticated', 'collab_grant_scope(uuid,uuid,text,text,text,text[],uuid)', 'execute')
     or has_function_privilege('anon', 'collab_invite(uuid,text,text,text,timestamptz,uuid)', 'execute') or has_function_privilege('authenticated', 'collab_change_role(uuid,uuid,integer,text)', 'execute')
     or has_function_privilege('authenticated', 'collab_resend(uuid,uuid,integer,text,timestamptz)', 'execute') then raise exception 'FAIL 8a: a client role can call a membership function'; end if;
  if not has_function_privilege('service_role', 'collab_remove(uuid,uuid,integer)', 'execute') then raise exception 'FAIL 8b: service role cannot call it'; end if;
  raise notice 'collaborators_membership_safety: ALL PASS';
end $$;
rollback;
