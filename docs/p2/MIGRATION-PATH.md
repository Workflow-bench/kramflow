# Moving in from another tool, and moving out (KF-007, KF-355)

## What exists now (verified in code)
- Spreadsheet import with a column mapping step and a preview before anything is saved; source row numbers are kept on imported cues.
- Whole-event export (JSON + readable pack) with the schema in `docs/export/EVENT-EXPORT-SCHEMA.md`, so data can leave at any time.
- Imported cues get new IDs; the original row reference is kept as provenance.

## Rehearsal before live (assistance, not automation)
1. Import into a NEW event, never over a live one.
2. Read the mapping preview; fix columns that guessed wrong.
3. Run the readiness overview and the call sheet; compare with the old document line by line for the first show.
4. Run a rehearsal (the Rehearsal view is clearly marked not live).
5. Keep the old tool as the source of truth until the team has run one real rehearsal on KramFlow.

## Honest limits
- Historical actual times and acknowledgements from the old tool are NOT invented. They are shown as unknown unless the old tool exported them (KF-269).
- A guided human walkthrough ("migration assistance") is a service decision, not software: see the decision bundle.
