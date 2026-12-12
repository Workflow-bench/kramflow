# Current capabilities, checked before building (KF-005)

Every area is marked against what the app does **today** and the highest kind of verification achieved (`docs/verification/VERIFICATION-KINDS.md`). "Prepared" means code and SQL exist and the database objects are not applied. This is a reconciliation snapshot of Batch 4; the per-requirement status lives in `STATUS.csv` in the delivery workflow and is the record.

| Area | State | Kind | Evidence / pointer | Remaining |
|---|---|---|---|---|
| Plan editing (form, drag reorder, bulk, undo, search) | Met | K3/K4 | `app/e/[eventId]/operator/cue-sheet`, delivery KF-002/004 | Inline cell editing, detail inspector (KF-048) |
| Live-cue protection in Plan (delete, move, search pinning) | Met locally | K3/K4 | `lib/live-structure.ts` | Moves are asked first; the server does not yet refuse a move |
| Save status vocabulary | Met locally | K3 | `lib/save-status.ts`, program form footer | Not audited on every form |
| Import (XLSX, CSV, paste, AI) | Met locally | K3/K4 | `lib/import`, `qa/import-*` | Atomic import function unapplied (K5) |
| Export with provenance, preview, scope | Met locally | K3 | `lib/export`, export dialog | K5 under real roles |
| Emergency pack (draft or issued source, fallback text, support owner) | Met locally | K4 | `.../emergency/page.tsx` | Fallback drill not run |
| Issue, amendment, acknowledgement | Prepared | K3/K4 | Batch 1 | Migrations unapplied (K5) |
| Readiness, My call, Backstage | Prepared | K3/K4 | Batch 3 | Atomic assertion function unapplied; 501 until installed |
| Control authority, live commands, receipts | Prepared | K3/K4 | Batch 2 | Receipts migration unapplied; concurrency (K5) |
| Degraded mode / stopped commands | Met locally | K3/K4 | `lib/degraded-policy.ts` | Drill (K6) |
| Displays and share links (projection, preview, revoke, freshness) | Met locally | K3/K4 | `lib/server/display-projection.ts` | Real displays (K6) |
| AI assistance | Met (review-only) | K1/K3 | `lib/ai/boundary.test.ts` | No provider call made |
| Roles and permissions | Partial | K3 only | route tests (mocked) | K5 plan |
| Accessibility | Partial | K4 on 3 surfaces | `qa/p1-batch4` | Other surfaces, screen reader |
| Backup and restore | Not done | none | `BACKUP-RESTORE-DRILL.md` | Drill |
| Security scan | BLOCKED | none | no `HAWK_API_KEY` | A scan |
| Device automation (cue to hardware) | Not built, by design | - | `lib/domain/machine-actions.ts` keeps cues and bindings separate | Owner decision |
