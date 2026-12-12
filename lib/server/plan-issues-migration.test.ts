import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// STATIC source checks on the prepared SQL. These do NOT prove database
// behaviour: nothing here runs against Postgres and the migration is unapplied.
// The real checks are in supabase/tests/plan_issues_immutability.sql, which
// needs an isolated, separately authorized database.

const root = path.resolve(__dirname, "../..");
const sql = readFileSync(path.join(root, "supabase/migrations/20261026090000_plan_issues.sql"), "utf8");
const code = sql.replace(/--.*$/gm, ""); // ignore comments
const regression = readFileSync(path.join(root, "supabase/tests/plan_issues_immutability.sql"), "utf8");

describe("plan_issues migration (static source checks, not database proof)", () => {
  it("keeps no foreign key whose action would have to UPDATE an issued row", () => {
    const table = code.slice(code.indexOf("create table if not exists plan_issues"), code.indexOf(");", code.indexOf("create table if not exists plan_issues")));
    expect(table).not.toMatch(/auth\.users/);
    expect(table).not.toMatch(/on delete set null|on delete set default|on update/i);
    // the only referential action is the event cascade, which deletes rather than updates
    expect(table.match(/references/gi)).toHaveLength(1);
    expect(table).toMatch(/event_id uuid not null references events\(id\) on delete cascade/);
  });
  it("stores attribution as a non-null opaque id plus a name", () => {
    expect(code).toMatch(/issued_by_user_id uuid not null,/);
    expect(code).toMatch(/issued_by_name text,/);
  });
  it("the immutability trigger rejects every update with no exemption", () => {
    const fn = code.slice(code.indexOf("create or replace function plan_issues_reject_update"), code.indexOf("$$;", code.indexOf("begin")));
    expect(fn).toMatch(/raise exception/);
    expect(fn).not.toMatch(/\bif\b|\bnew\b|\bwhen\b/i); // no conditional that could allow a change
    expect(code).toMatch(/before update on plan_issues\s+for each row execute function plan_issues_reject_update\(\)/);
    expect(code).not.toMatch(/create trigger[^;]*\bwhen\b/i);
  });
  it("makes attempt ids unique per event so a retry cannot duplicate a version", () => {
    expect(code).toMatch(/create unique index if not exists plan_issues_event_attempt_idx on plan_issues\(event_id, attempt_id\) where attempt_id is not null/);
  });
  it("ships a database regression script covering edits, issuer deletion and duplicate attempts", () => {
    for (const needle of ["snapshot update was allowed", "hash update was allowed", "version update was allowed", "attribution update was allowed", "delete from auth.users", "duplicate attempt id", "did not cascade"]) {
      expect(regression).toContain(needle);
    }
    expect(regression.trim().endsWith("rollback;")).toBe(true);
  });
});
