// Creates one new account on the throwaway local stack, with a random password and a local-only address, and appends it
// to the env file named by KRAMFLOW_CI_ENV_FILE. It never resets an existing password and never writes repository secrets.
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createAccount } from "./admin.mjs";

const envFile = process.env.KRAMFLOW_CI_ENV_FILE;
if (!envFile) {
  console.error("KRAMFLOW_CI_ENV_FILE is not set");
  process.exit(1);
}
const email = `ci-operator-${randomUUID().slice(0, 8)}@kramflow.test`;
const password = `E2E-${randomUUID()}`;
if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${password}`);
const id = await createAccount(process.env, { email, password });
appendFileSync(envFile, `E2E_TEST_EMAIL=${email}\nE2E_TEST_PASSWORD=${password}\n`, { mode: 0o600 });
console.log(`[provision-ci-account] created a disposable account (id=${id})`);
