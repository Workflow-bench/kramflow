-- NOT RUN. Isolated-database regression for 20261103090000_p2_ops_records.sql. Expected outcomes are in the comments.
begin;
-- 1. a record with a non-object data payload is rejected (check violation)
-- insert into ops_records(id, event_id, kind, data) values (gen_random_uuid(), '<event>', 'task', '"text"'::jsonb);
-- 2. an unknown kind is rejected (check violation)
-- insert into ops_records(id, event_id, kind, data) values (gen_random_uuid(), '<event>', 'surprise', '{}'::jsonb);
-- 3. scope_kind without scope_id (or the reverse) is rejected
-- insert into ops_records(id, event_id, kind, scope_kind, data) values (gen_random_uuid(), '<event>', 'task', 'cue', '{}'::jsonb);
-- 4. as a member (authenticated): select works for an event-visible kind, returns zero rows for 'availability' and 'assignment_offer'; insert/update/delete are denied.
-- 5. as anon: no rows, no writes.
-- 6. notification_prefs: a user reads only their own row; quiet_start outside 0..1439 is rejected.
rollback;
-- (R1 F3 backstops, NOT RUN) in an isolated database: a second live show_info for the same show, a second timing_rule for the same cue, a second doc_ack for the same (document, version, person)
-- and a second `chosen` resolution_option for the same requirement are each rejected by their unique partial index (ops_records_one_*); a removed one does not count.
