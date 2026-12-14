// prepare <dir>: copies ci/supabase/config.toml and supabase/migrations into a fresh <dir>/supabase.
// env <dir> <envfile>: reads `supabase status` for that directory, masks the keys, and writes only what the build and
//                      tests need into <envfile> (mode 0600). Nothing secret is printed.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { assertLocalTarget, CI_STACK_ID } from "./target-guard.mjs";

const [command, dir, envFile] = process.argv.slice(2);
const root = path.resolve(import.meta.dirname, "../..");

if (command === "prepare" && dir) {
  const target = path.join(dir, "supabase");
  if (existsSync(target)) throw new Error(`${target} already exists; the CI stack must start from a fresh directory`);
  mkdirSync(target, { recursive: true });
  cpSync(path.join(root, "ci/supabase/config.toml"), path.join(target, "config.toml"));
  cpSync(path.join(root, "supabase/migrations"), path.join(target, "migrations"), { recursive: true });
} else if (command === "env" && dir && envFile) {
  const out = execFileSync(process.env.SUPABASE_BIN || "supabase", ["status", "--workdir", dir, "-o", "env"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const status = Object.fromEntries(out.split("\n").map((l) => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  if (process.env.GITHUB_ACTIONS) for (const [k, v] of Object.entries(status)) if (/KEY|SECRET|DB_URL/.test(k) && v) console.log(`::add-mask::${v}`);
  const env = {
    KRAMFLOW_CI_STACK: CI_STACK_ID,
    NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
    NEXT_PUBLIC_SITE_URL: "http://localhost:3310",
  };
  assertLocalTarget(env);
  writeFileSync(envFile, Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
  console.log("[local-stack] local credentials written (not shown)");
} else {
  console.error("usage: local-stack.mjs prepare <dir> | env <dir> <envfile>");
  process.exit(1);
}
