-- NOT RUN. Isolated-database regression for 20261104090000_p2_display_fleet.sql.
begin;
-- 1. display_profiles.format defaults to '{}' for existing rows and rejects a non-object ('[]'::jsonb) or an oversized value.
-- 2. display_registry.app_version rejects a string longer than 40 characters.
-- 3. display_registry.retired_at is null for existing rows; the register route sets it only on a retire confirmation from the display itself.
rollback;
