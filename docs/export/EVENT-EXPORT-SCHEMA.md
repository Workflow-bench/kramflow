# KramFlow full-event export — schema `kramflow-event-export/1`

One JSON document from `GET /api/events/{eventId}/export/full` (editors and owners). It is a portable copy of an event's *structured* data. It is not a backup of
the database: it holds no files, no presenter contacts, no secrets and no history of who changed what.

| Key | What it holds |
|---|---|
| `schema` | The string `kramflow-event-export/1`. A new incompatible layout gets a new number. |
| `generatedAt` | When the file was made (UTC, ISO 8601). |
| `generatedBy` | `{ name, role }` of the person who made it. |
| `event` | `{ id, name, venue, timezone, eventDate }`. `timezone` is an IANA zone or `null` (then times carry no zone). |
| `plan` | `{ provenance, sessions }`: exactly the `full` pack of the cue export at viewer scope. Every cue has its stable `id`; times are the planned times after the duration calculation, not actual times. |
| `issuedVersions` | Summaries of issued plan versions (`versionNumber`, `label`, `note`, `contentHash`, `cueCount`, `issuedByName`, `issuedAt`), or `null` if not readable. |
| `actuals` | `{ [cueId]: { actualStart, actualEnd } }` for the most recent run of each cue, or `null` (not allowed for viewers / not readable). |
| `requirements` | What the show needs, each with `scope`, `criticality`, `department`, `owner`, `window`, `source` (system, ref, link, when it was read) and its `assignments` (label, person id, call time/place/release, response). `null` if readiness is not readable. |
| `people` | `{ id, name, department }`. Never phone numbers or emails. |
| `media` | References: `name`, `kind`, `version`, `approval`, `approvedForVersion`, `essential`, `link`, `fallbackVersion`. Never the files. |
| `omitted` | Sections left out and why, so an absent section is never mistaken for an empty one. |
| `fingerprint` | SHA-256 of the content (not the timestamp or the maker): an unchanged event gives the same value. |

Rules a reader can rely on: ids are stable and are the same ids the app uses; `null` means "not available here", `[]`/`{}` means "none recorded"; nothing in the file
is derived from a presenter contact.
