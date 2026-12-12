# Permissions beyond the visible UI: isolated test plan (KF-259)

**Status: PLAN ONLY. No real-database or isolated-role test has been run.** What exists is K3 (mocked authorization) and K1 (source guards). Those are useful; they are not database verification and must not be reported as such (`VERIFICATION-KINDS.md`).

## What exists today (K1/K3)

| Surface | Local check | Kind |
|---|---|---|
| Every API route's minimum role | `requireEventAccess` mocked per role in each `route.test.ts`; `app/api/route-security.test.ts` | K3 |
| AI routes: role, event scope, no contacts to the model | `lib/ai/boundary.test.ts`, `app/api/ai/routes.test.ts` | K1 + K3 |
| Export fields by role (viewer gets no presenter contact) | `lib/export/*.test.ts`, `export-preview-route.test.ts` | K3 |
| Share-link viewers: read-only, projection per screen, contacts only on a backstage link | `app/api/display-view/*.test.ts`, `app/api/share-links/preview.test.ts` | K3 |
| Search fields | `lib/cue-search.test.ts` (searches only fields the role can see) | K3 |
| Readiness statements by role/scope | `lib/server/readiness-commands` tests over `readiness-fake-db` | K3 |

## What an isolated run must do (K5)

Environment: a throwaway Supabase project or local Postgres with ALL migrations applied, **no real event data**, created for the test and destroyed after. Never the live project (`ledtrtpxvmcpwupafehk`).

1. Create disposable users with real sessions: owner, editor, viewer, a collaborator with a scoped grant, a stranger (member of no event), and an unauthenticated client. Use test addresses; keep the credentials in the test's own secret store, not in the repo.
2. Seed one event with: two sessions, cues with presenter contacts, a share link (public) and a backstage link, an issued plan version, a live run, readiness requirements with a person's contact.
3. For each role, call the REAL routes (not mocks) and the Supabase client directly with that role's JWT:
   - read and write every table the routes touch (expect RLS to refuse what the matrix refuses);
   - `GET` every export format and the export preview; diff the fields against the matrix;
   - search for a contact string and for operator-private notes;
   - open a display link of each audience and compare the JSON to the preview (`/api/share-links/{id}/preview`);
   - try a token against owner-only routes (expect refusal).
4. Realtime: subscribe as each role to the live-state and program channels; assert no payload carries a presenter contact or operator-private note.
5. Record per case: role, route/table, expected, observed, kind (K5), commit hash, migration set applied.

## Expected matrix (to confirm, not to assume)

| Capability | Owner | Editor | Viewer | Scoped | Stranger | Token (public) | Token (backstage) |
|---|---|---|---|---|---|---|---|
| Read cues | yes | yes | yes | in scope | no | per screen projection | per screen projection |
| Presenter contact | yes | yes | no | by grant | no | never | Green Room screen only |
| Operator-private notes/team | yes | yes | yes (as the app shows today) | by grant | no | never | never |
| Write plan | yes | yes | no | by grant | no | no | no |
| Issue plan, share links, alerts | yes | no | no | by grant | no | no | no |
| Live commands | holder only | holder only | no | by grant | no | no | no |

The viewer row for operator-private notes records current behaviour for the owner to confirm; it is a decision, not a finding (`OWNER-DECISIONS.md`).

## Result record

Not run. Blocked on: an isolated database, disposable authenticated roles, and permission to create them.
