-- PREPARED, NOT APPLIED. Do not apply to shared or hosted data; run supabase/tests/p2_display_fleet.sql on an isolated database first.
-- P2 full pass, display fleet (inventory KF-244, 246, 249):
--
--   display_profiles.format      formatting choices for a custom display (font scale, contrast, aspect ratio, mirroring, spacing); validated by the route.
--   display_registry.app_version the build a display is running, sent with its heartbeat, so the fleet page can show target vs actual version.
--   display_registry.retired_at  set by the SCREEN itself when it confirms it has stopped showing content after a retire command. Absent = not confirmed.
--
-- Additive: no table or column is dropped, renamed or retyped. A database without these columns keeps working; the routes retry without them and say so.
begin;

alter table display_profiles add column if not exists format jsonb not null default '{}'::jsonb check (jsonb_typeof(format) = 'object' and pg_column_size(format) <= 2000);
alter table display_registry add column if not exists app_version text check (app_version is null or length(app_version) <= 40);
alter table display_registry add column if not exists retired_at timestamptz;

commit;
