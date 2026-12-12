# Backup and restore proof (KF-261)

**Status: DEFINED, NOT PERFORMED. Nothing here has been restored.** Reporting "recovered" requires the drill below on an isolated copy. This file records what must be kept, who owns recovery, and how to report what was actually recovered.

## Recovery ownership (owner decision D6)

| Item | Value |
|---|---|
| Recovery owner (named person) | **UNASSIGNED. Owner to name.** |
| Deputy | **UNASSIGNED** |
| Where backups are held and who can read them | **Not verified.** Check the hosting provider's backup/point-in-time-recovery setting for the production project before the pilot; this repository cannot see it. |
| Retention (how far back) | **Not verified.** Record the provider's actual window; do not promise one. |

## Records the show cannot lose

Plan rows (sessions, cues, partitions); issued plan versions and their content hashes; runs and run events (insert-only); readiness requirements, assignments and assertions; presenter contacts (restricted table); share links (revocation state); event members and scoped grants; command receipts. Files uploaded by users (media references) are references, not stored files, today.

## Drill (isolated copy only)

1. Take the provider's backup (or a logical dump) of a **disposable** project seeded with a rehearsal event. Note the time and the size.
2. Restore it into a second empty disposable project. Record the time it took.
3. Run the integrity checks below against the restored copy and write the answers down.
4. Open the restored event in the app (pointed at the copy) as its owner: the plan, the issued versions, a past run and the readiness view must load.
5. Report in the table; leave a blank row blank rather than guessing.

| Check | Source count | Restored count | Same? |
|---|---|---|---|
| sessions / programs / partitions | | | |
| plan_issues (and each content hash equal) | | | |
| runs / run_events | | | |
| requirements / assignments / assertions | | | |
| program_contacts | | | |
| share_links (revoked ones still revoked) | | | |
| event members and scoped grants | | | |
| command receipts | | | |

What was NOT recovered, and anything that needed manual repair: ______

Drill performed by / date / time to restore: **not performed.**

## Also record

- A readable export of an event (JSON, with provenance) is available from Plan, Export; it is a per-session plan export, not a backup of runs or readiness. Do not describe it as a backup.
- The Emergency pack is paper for the show, not a data backup.
