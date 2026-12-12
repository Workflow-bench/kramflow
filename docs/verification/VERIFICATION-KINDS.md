# Kinds of verification (KF-411)

A passing build is not proof that a live show is safe. Every claim about this product names which kind of check backs it. A check of one kind never stands in for a higher kind.

| Kind | What it is | Examples here | What it can show | What it can NOT show |
|---|---|---|---|---|
| **K1 Source inspection** | A person (or a test that reads source files) looked at the code or the SQL text | `lib/ai/boundary.test.ts`, `lib/shell-audit.test.ts`, `supabase/rollout-safety.test.ts` | A rule is present in the text; a new file cannot skip a rule unnoticed | That the code runs, or that Postgres accepts the SQL |
| **K2 Static checks** | Compiler, linter, production build | `tsc --noEmit`, `eslint`, `next build --webpack` | Types agree; the app compiles | Behaviour |
| **K3 Model tests** | Unit and route tests over in-memory fakes and mocked authorization | `lib/test/readiness-fake-db.ts`, `app/api/**/*.test.ts` | Logic and contracts, including refusals, given the fake's rules | Real database behaviour: row-level security, locking, triggers, constraints, concurrency. **A mocked authorization or SQL-concurrency model is K3, never K5.** |
| **K4 Browser behaviour** | Real components in real Chromium with real keystrokes, with the network replaced by a scripted fixture | `qa/**/*.mounted.test.ts` | What a person sees and can do on that screen; focus, size, reflow | A real server, other users, a real device or network |
| **K5 Real server persistence** | The app and the migrations against a real, isolated Postgres/Supabase with separate authenticated roles | **None performed yet** | Constraints, triggers, RLS, realtime, atomic functions, locking | Other people, real venues |
| **K6 Multi-user / deployed acceptance** | Two or more people or devices on a deployed environment; a rehearsal or pilot | **None performed yet** (fallback drill is prepared, not run) | The product works for a team | - |

## Rules

1. Report the highest kind actually achieved, per requirement, and say what was not run. "Tests pass" is not a verification claim until it names the kind.
2. A K3 or K4 pass may support "behaves correctly in the model/on this screen". It may not be reported as "database-verified", "secure" or "ready for a show".
3. Anything that needs K5 or K6 and has not had it stays listed as an open gate, even if every K1 to K4 check is green.
4. A skipped or unavailable check (for example no browser, no API key) is recorded as BLOCKED, never as passed.
5. Performance numbers need a stated device, data size and method; none are agreed yet (see `OWNER-DECISIONS.md`).

## Where each kind stands today

| Area | Highest kind achieved | Open |
|---|---|---|
| Plan, import, export, emergency pack | K4 (fixtures) | K5 (atomic import function, export under real roles), K6 |
| Share links, display projection | K3 + K4 | K5 (token routes against real tables), K6 on a real display |
| Readiness and live execution | K3 + K4 | K5: unapplied migrations, unrun SQL regressions, two-session and receipt concurrency; K6 |
| Permissions / roles | K3 (mocked authorization) | K5 with independent authenticated roles (`PERMISSIONS-ISOLATED-TEST-PLAN.md`) |
| Accessibility | K4 on three mounted surfaces (axe, geometry, reflow, keyboard) | Screen-reader pass, other surfaces, K6 |
| AI | K1 + K3 | No provider was called; K5/K6 not applicable until a key is supplied |
| Backup and restore | none | K5 drill (`BACKUP-RESTORE-DRILL.md`) |
| Security scan | BLOCKED: no `HAWK_API_KEY` | A scan, then fixes |
