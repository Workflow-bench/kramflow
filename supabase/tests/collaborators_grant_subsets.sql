-- Isolated database ONLY. Regression for 20261113100000_collaborators_invite_recheck_and_grant_subsets.sql (collab_grant_scope narrowing contract and the collab_invite re-check). One transaction, rolled back.
-- Needs three rows in auth.users. The two-session invitation/acceptance races are in integration/run-membership-races.py.
begin;
do $$
declare
  u1 uuid; u2 uuid; u3 uuid; ev uuid := gen_random_uuid(); rid uuid; res jsonb; n integer; first_id uuid;
begin
  select id into u1 from auth.users order by created_at limit 1;
  select id into u2 from auth.users where id <> u1 order by created_at limit 1;
  select id into u3 from auth.users where id not in (u1, u2) order by created_at limit 1;
  if u3 is null then raise exception 'FAIL: need three auth.users rows'; end if;
  insert into events (id, owner_id, name) values (ev, u1, 'ZZ gs A');
  insert into event_collaborators (event_id, user_id, invited_email, status, role, accepted_at) values (ev, u2, 'm@example.com', 'accepted', 'viewer', now());

  -- 1. a fresh grant is returned with the abilities AS STORED (null = the full preset, a list = exactly that list)
  res := collab_grant_scope(ev, u2, 'controller', 'event', ev::text, null, u1);
  if res->>'status' <> 'granted' or jsonb_typeof(res->'only') <> 'null' then raise exception 'FAIL 1a: %', res; end if;
  first_id := (res->>'id')::uuid;
  res := collab_grant_scope(ev, u2, 'caller', 'event', ev::text, array['live.call','plan.read'], u1);
  if res->>'status' <> 'granted' or (res->'only') <> '["live.call","plan.read"]'::jsonb then raise exception 'FAIL 1b: %', res; end if;
  res := collab_grant_scope(ev, u2, 'observer', 'event', ev::text, '{}'::text[], u1);
  if res->>'status' <> 'granted' or (res->'only') <> '[]'::jsonb then raise exception 'FAIL 1c: an empty list was not stored as an empty list: %', res; end if;

  -- 2. the same place and preset: identical narrowing is 'exists' (with the stored grant), anything else is a 'conflict' that changes nothing
  res := collab_grant_scope(ev, u2, 'controller', 'event', ev::text, null, u1);
  if res->>'status' <> 'exists' or (res->>'id')::uuid <> first_id or jsonb_typeof(res->'only') <> 'null' then raise exception 'FAIL 2a: identical full grant: %', res; end if;
  res := collab_grant_scope(ev, u2, 'caller', 'event', ev::text, array['plan.read','live.call','live.call'], u1);
  if res->>'status' <> 'exists' or (res->'only') <> '["live.call","plan.read"]'::jsonb then raise exception 'FAIL 2b: identical subset in another order, with a repeat: %', res; end if;
  res := collab_grant_scope(ev, u2, 'controller', 'event', ev::text, array['live.call'], u1);
  if res->>'status' <> 'conflict' or jsonb_typeof(res->'only') <> 'null' then raise exception 'FAIL 2c: stored full, requested subset: %', res; end if;
  res := collab_grant_scope(ev, u2, 'caller', 'event', ev::text, null, u1);
  if res->>'status' <> 'conflict' or (res->'only') <> '["live.call","plan.read"]'::jsonb then raise exception 'FAIL 2d: stored subset, requested full: %', res; end if;
  res := collab_grant_scope(ev, u2, 'caller', 'event', ev::text, array['live.call'], u1);
  if res->>'status' <> 'conflict' then raise exception 'FAIL 2e: two different subsets: %', res; end if;
  res := collab_grant_scope(ev, u2, 'observer', 'event', ev::text, null, u1);
  if res->>'status' <> 'conflict' or (res->'only') <> '[]'::jsonb then raise exception 'FAIL 2f: stored none, requested full: %', res; end if;
  res := collab_grant_scope(ev, u2, 'controller', 'event', ev::text, '{}'::text[], u1);
  if res->>'status' <> 'conflict' then raise exception 'FAIL 2g: stored full, requested none: %', res; end if;
  select count(*) into n from event_member_scopes where event_id = ev and user_id = u2;
  if n <> 3 then raise exception 'FAIL 2h: a conflict changed the number of grants (%)', n; end if;
  if (select only_capabilities from event_member_scopes where id = first_id) is not null then raise exception 'FAIL 2i: a conflict widened or replaced the stored grant'; end if;

  -- 3. the earlier refusals still hold
  if collab_grant_scope(ev, u3, 'controller', 'event', ev::text, null, u1)->>'status' <> 'not_member' then raise exception 'FAIL 3a'; end if;
  if collab_grant_scope(ev, u1, 'controller', 'event', ev::text, null, u1)->>'status' <> 'owner' then raise exception 'FAIL 3b'; end if;
  if collab_grant_scope(ev, u2, 'controller', 'organization', 'org', null, u1)->>'status' <> 'unsupported_scope' then raise exception 'FAIL 3c'; end if;
  if collab_grant_scope(ev, u2, 'controller', 'show', 'nope', null, u1)->>'status' <> 'bad_target' then raise exception 'FAIL 3d'; end if;

  -- 4. collab_invite: an accepted member's address is refused (both the first check and the re-check agree), a fresh address is created
  if collab_invite(ev, 'M@Example.com', 'viewer', 't1', now() + interval '1 day', u1)->>'status' <> 'already_member' then raise exception 'FAIL 4a'; end if;
  if collab_invite(ev, 'new@example.com', 'viewer', 't2', now() + interval '1 day', u1)->>'status' <> 'created' then raise exception 'FAIL 4b'; end if;
  select count(*) into n from event_collaborators where event_id = ev and lower(invited_email) = 'm@example.com'; if n <> 1 then raise exception 'FAIL 4c: % rows for a member address', n; end if;

  -- 5. rights are unchanged: service role only
  if has_function_privilege('authenticated', 'collab_grant_scope(uuid,uuid,text,text,text,text[],uuid)', 'execute') or has_function_privilege('anon', 'collab_invite(uuid,text,text,text,timestamptz,uuid)', 'execute') or has_function_privilege('authenticated', 'collab_invite(uuid,text,text,text,timestamptz,uuid)', 'execute') then raise exception 'FAIL 5a'; end if;
  if not has_function_privilege('service_role', 'collab_grant_scope(uuid,uuid,text,text,text,text[],uuid)', 'execute') then raise exception 'FAIL 5b'; end if;
  raise notice 'collaborators_grant_subsets: ALL PASS';
end $$;
rollback;
