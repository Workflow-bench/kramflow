-- Settings 10 R1 M3: rights and shape of public.my_auth_sessions_v2(). Single session, ROLLED BACK, writes nothing. Run on an isolated database with 20261202090000_my_auth_sessions_v2.sql applied:
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/my_auth_sessions_v2.sql
-- Cross-account denial against REAL sign-in sessions needs real sign-ins, so it lives in the QA handoff script (settings-10 integration); this file proves the catalog facts and the anonymous/no-claims refusals.
begin;
do $$
declare f record; n int; denied boolean;
begin
  select p.prosecdef, p.provolatile, p.proconfig, p.proacl::text acl, pg_get_userbyid(p.proowner) owner, pg_get_function_result(p.oid) res into f from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.proname = 'my_auth_sessions_v2';
  if f.owner is null then raise exception 'function missing'; end if;
  if not f.prosecdef then raise exception 'must be security definer'; end if;
  if f.provolatile <> 's' then raise exception 'must be stable'; end if;
  if not ('search_path=""' = any (f.proconfig)) then raise exception 'search_path must be empty, got %', f.proconfig; end if;
  if f.res ~* '(token|ip|factor|hmac|secret|password|oauth)' then raise exception 'returns a sensitive-looking column: %', f.res; end if;
  if not has_function_privilege('authenticated', 'public.my_auth_sessions_v2()', 'execute') then raise exception 'authenticated must execute'; end if;
  if has_function_privilege('anon', 'public.my_auth_sessions_v2()', 'execute') then raise exception 'anon must not execute'; end if;
  if has_function_privilege('public', 'public.my_auth_sessions_v2()', 'execute') then raise exception 'public must not execute'; end if;

  -- anonymous: refused outright
  set local role anon;
  begin perform * from public.my_auth_sessions_v2(); denied := false; exception when insufficient_privilege then denied := true; end;
  reset role;
  if not denied then raise exception 'anon call was not refused'; end if;

  -- authenticated with NO subject (no auth.uid()): zero rows, never every account's rows
  set local role authenticated;
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  select count(*) into n from public.my_auth_sessions_v2();
  reset role;
  if n <> 0 then raise exception 'no-subject call returned % rows', n; end if;

  -- a subject who owns nothing: zero rows
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', gen_random_uuid())::text, true);
  select count(*) into n from public.my_auth_sessions_v2();
  reset role;
  if n <> 0 then raise exception 'stranger call returned % rows', n; end if;
  raise notice 'my_auth_sessions_v2 rights ok';
end $$;
rollback;
