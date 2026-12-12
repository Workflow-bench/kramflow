# Connector destinations and credentials (R1 F1)

A connection can only read from a destination an administrator installed for that event. An event owner cannot choose a host, an address or a secret, in the dry run, in a saved connection, in a sync or in a webhook.

## What is installed, and by whom

One row per (event, key) in `integration_destinations` (prepared in `supabase/migrations/20261106090000_p2_integrations.sql`, **not applied**):

| column | meaning |
|---|---|
| `event_id`, `key` | which event may use it, and the name a connection refers to (`rentals`) |
| `host` | the one public hostname it may call (lower-case, no port, no path) |
| `secret_ref` | the **name** of a server environment variable suffix: the value is read from `KRAMFLOW_CONNECTOR_<secret_ref>` (and `_PREVIOUS` during rotation). Null means no credential is sent. |
| `approved_by` | who installed it |
| `revoked_at` | set to turn the destination off everywhere at once |

Rows are written with the service role by an operator. No route creates or edits one, and `authenticated` and `anon` have no table privileges. A connection stores only `{binding, path, id/version/updated-at field names, fields, linkPath}`.

## Fail-closed behaviour

| state | dry run | save | sync | webhook |
|---|---|---|---|---|
| table not installed | 501 `not enabled` | 501 | 501 | 404 |
| no destination for this event/key | 409 `destination_not_installed` | 409 | 409 | 404 |
| destination revoked | 409 `destination_revoked` | 409 | 409 | 404 |
| installed host is not a public name | 409 `destination_invalid` | 409 | 409 | 404 |

In every one of those cases no secret is read and no network call is made. Nothing falls back to a global credential.

## What the network layer enforces

`lib/server/egress.ts` resolves the hostname itself, refuses the request if **any** resolved address is loopback, private, link-local (including the cloud metadata address), carrier-grade NAT, multicast, reserved or documentation space (IPv4 and IPv6, including IPv4-mapped, NAT64 and 6to4 forms), and then connects to that validated address (the name is only the TLS name and Host header), so a second DNS answer cannot rebind the connection. Redirects are refused. The body is capped at 2,000,000 characters, the exchange has a 10 s deadline, and the sync engine retries at most 3 times per page. Tests use a fake resolver and a fake socket; nothing leaves the process.

## Not proved here

The SQL is unrun; `integration_destinations` has a row in the prepared isolated-database test list only. Real DNS, real TLS and a real provider were not exercised. Whether a specific customer's system offers a usable feed is still an owner/provider question (see the decision bundle).
