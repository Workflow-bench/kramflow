-- NOT RUN. Isolated database only. Regression for 20261102090000_p2_editorial.sql.
do $$
declare ev uuid := gen_random_uuid(); h uuid := gen_random_uuid(); u uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email) values (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'zz-fx-' || u || '@example.invalid');
  insert into events (id, name, owner_id) values (ev, 'T', u);
  -- a lock must expire within 12 hours and carry a reason
  begin insert into program_locks (program_id, event_id, owner_user_id, owner_name, reason, expires_at) values (gen_random_uuid(), ev, u, 'A', 'ab', now() + interval '1 hour'); raise exception 'FAIL short reason accepted';
  exception when check_violation then null; end;
  -- (R1 F3) the 12-hour bound is enforced by the acquisition function, because a renewal keeps created_at as the fencing identity
  begin perform ops_acquire_lock(ev, gen_random_uuid(), u, 'A', 'editing cue', now(), now() + interval '2 days', 25); raise exception 'FAIL lock over 12h accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  insert into program_locks (program_id, event_id, owner_user_id, owner_name, reason, expires_at) values (gen_random_uuid(), ev, u, 'A', 'editing cue', now() + interval '10 minutes');
  -- history is append-only
  insert into object_history (id, event_id, object_kind, object_id, action, actor_name, summary) values (h, ev, 'cue', 'c1', 'edit', 'A', 'x');
  begin update object_history set summary = 'y' where id = h; raise exception 'FAIL history updated';
  exception when restrict_violation then null; end;
  begin delete from object_history where id = h; raise exception 'FAIL history deleted';
  exception when restrict_violation then null; end;
  begin insert into object_history (id, event_id, object_kind, object_id, action, actor_name, summary) values (gen_random_uuid(), ev, 'nope', 'c1', 'edit', 'A', 'x'); raise exception 'FAIL unknown object kind accepted';
  exception when check_violation then null; end;
  raise notice 'p2_editorial: all checks passed';
end $$;
