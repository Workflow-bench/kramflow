-- Signed-in devices (Settings 10 / D05). ADDITIVE and READ-ONLY. One helper that lets a signed-in person read the list of THEIR OWN native sign-in sessions.
-- It does not create, alter or grant anything on the sign-in service's own (auth.*) tables, and it cannot end, edit or create a session.
--   * security definer, because the sign-in service's tables are not readable by the app's roles; the function reads only rows where user_id = auth.uid() (the verified caller), so one account can never see another's.
--   * search_path = '' and every name fully qualified, so nothing in a caller-controlled schema can be picked up.
--   * returns an ALLOWLIST: session id, start, last refresh, expiry, the user-agent text and whether this row is the caller's own current session. No address, no token or token hash, no factor, no client id.
--   * execute is granted to authenticated only (revoked from public, anon and service_role-by-default inheritance via public).
-- The app treats a MISSING function as "no list installed" and keeps the sign-out actions working, so this can be applied after the code ships.
begin;

create or replace function public.my_auth_sessions()
returns table (session_id uuid, started_at timestamptz, refreshed_at timestamptz, expires_at timestamptz, user_agent text, is_current boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id,
         s.created_at,
         (s.refreshed_at at time zone 'UTC'),
         s.not_after,
         left(s.user_agent, 512),
         (s.id::text = (auth.jwt() ->> 'session_id'))
    from auth.sessions s
   where s.user_id = auth.uid()
     and auth.uid() is not null
     and (s.not_after is null or s.not_after > now())
   order by s.created_at desc
   limit 50
$$;

revoke all on function public.my_auth_sessions() from public;
revoke all on function public.my_auth_sessions() from anon;
grant execute on function public.my_auth_sessions() to authenticated;

commit;
