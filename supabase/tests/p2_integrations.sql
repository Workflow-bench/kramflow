-- NOT RUN. Isolated-database regression for 20261106090000_p2_integrations.sql.
begin;
-- 1. integration_connectors.enabled defaults to false; a kind other than 'feed' is rejected.
-- 2. webhook_deliveries: a second insert of the same (connector_id, delivery_id) is a unique violation (the route answers it as a duplicate).
-- 3. integration_sync_state and webhook_deliveries are readable by nobody except the service role (no policy for authenticated or anon).
-- 4. deleting a connector cascades its sync state and delivery ids.
-- 5. (R1 F1) integration_destinations: anon and authenticated can neither read nor write it; only the service role installs a binding. A host with an upper-case letter, a slash, a port or no dot is rejected by the check; a secret_ref not in UPPER_SNAKE is rejected.
-- 6. (R1 F1) deleting an event cascades its destinations; (event_id, key) is unique, so a key cannot silently point at a second host.
rollback;
