-- Hardening that was applied to the hosted project right after 20261112100000_auditorium_delete_restore.sql (hosted version 20261111195229, name auditorium_delete_restore_hardening). Checked in here so the repository and the deployed database agree.
--   * programs_auditorium_same_event() is SECURITY DEFINER (it takes a share lock on the room row); a trigger function needs no EXECUTE for the roles that fire it, so it is not callable over /rest/v1/rpc.
--   * the two trigger functions of this slice have a pinned search_path.
-- Idempotent. Run after 20261101090000_show_readiness.sql and 20261112100000_auditorium_delete_restore.sql (it alters functions they create).
begin;

revoke all on function programs_auditorium_same_event() from public, anon, authenticated;
alter function auditoriums_no_edit_when_deleted() set search_path = public;
alter function readiness_assertions_append_only() set search_path = public;

commit;
