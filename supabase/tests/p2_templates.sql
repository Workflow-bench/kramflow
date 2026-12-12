-- NOT RUN. Isolated-database regression for 20261105090000_p2_templates.sql.
begin;
-- 1. plan_templates: UPDATE and DELETE (outside cascade) raise 'append-only'; a second row with the same (event_id, name, version) is a unique violation.
-- 2. plan_templates.snapshot larger than 200000 bytes or not an object is rejected.
-- 3. template_uses: one row per (event_id, session_id); members read, nobody writes except the service role.
rollback;
