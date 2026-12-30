# E2E tests

Real end-to-end tests against the dev server and a real database — no mocking — but only ever a **throwaway local Supabase stack**. They refuse any other target (`scripts/ci/target-guard.mjs`) before making a request, and they fail, not skip, when something is missing. CI runs exactly these steps.

## Running locally

Needs Docker and the Supabase CLI (CI pins 3.0.0).

```bash
node scripts/ci/local-stack.mjs prepare /tmp/kf-stack        # a fresh directory each time
supabase start --workdir /tmp/kf-stack
node scripts/ci/local-stack.mjs env /tmp/kf-stack /tmp/kf-ci.env
set -a; . /tmp/kf-ci.env; set +a
KRAMFLOW_CI_ENV_FILE=/tmp/kf-ci.env node scripts/ci/provision-ci-account.mjs
set -a; . /tmp/kf-ci.env; set +a
npm run test:e2e                                             # starts its own server on port 3310
supabase stop --workdir /tmp/kf-stack --no-backup
rm -rf /tmp/kf-stack /tmp/kf-ci.env
```

The variables exported above take priority over `.env.local`, so a hosted project configured there is not used.

The test removes only the events it created, by id.
