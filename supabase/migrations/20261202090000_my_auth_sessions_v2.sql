-- Signed-in devices (Settings 10 / R1 M3). FORWARD REPAIR, additive. The first helper (20261125090000, public.my_auth_sessions()) returns the NEWEST 50 sessions and says nothing about how many exist; an account with more
-- than 50 active sessions could lose its OWN current session from the answer (reproduced on the isolated stack with 51 real sign-ins: 50 rows, no current marker). That migration is left as it was; this adds a second helper
-- and the app reads only this one.
--   public.my_auth_sessions_v2() returns the newest 50 sessions PLUS the caller's own current session when it is older, and on every row the TOTAL number of the caller's active sessions. The app compares the total with the
--   number of rows returned, so a capped list is reported as partial with its count, never as complete, and the current marker is never invented.
-- Same rules as the first helper: security definer, stable, search_path = '' with every name qualified; only the caller's own rows (user_id = auth.uid()); an allowlist with no address, token, hash, factor or client id;
-- execute for authenticated only. It creates, edits and ends nothing, and alters no Supabase-owned table. A missing function is treated by the app as "no list installed".
begin;

create or replace function public.my_auth_sessions_v2()
returns table (session_id uuid, started_at timestamptz, refreshed_at timestamptz, expires_at timestamptz, user_agent text, is_current boolean, total_count bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select s.id, s.created_at, s.refreshed_at, s.not_after, s.user_agent,
           (s.id::text = (auth.jwt() ->> 'session_id')) as cur,
           count(*) over () as total
      from auth.sessions s
     where auth.uid() is not null
       and s.user_id = auth.uid()
       and (s.not_after is null or s.not_after > now())
  ), ranked as (
    select m.*, row_number() over (order by m.created_at desc, m.id) as rn from mine m
  )
  select r.id,
         r.created_at,
         (r.refreshed_at at time zone 'UTC'),
         r.not_after,
         left(r.user_agent, 512),
         r.cur,
         r.total
    from ranked r
   where r.rn <= 50 or r.cur
   order by r.created_at desc, r.id
$$;

revoke all on function public.my_auth_sessions_v2() from public;
revoke all on function public.my_auth_sessions_v2() from anon;
grant execute on function public.my_auth_sessions_v2() to authenticated;

commit;
