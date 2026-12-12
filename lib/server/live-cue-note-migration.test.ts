import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// STATIC source checks on the prepared SQL. They do NOT prove database behaviour: nothing runs against Postgres and the migration is
// unapplied. The real checks are in supabase/tests/cue_note_fence.sql (NOT RUN, needs an isolated database).
const root = path.resolve(__dirname, "../..");
const sql = readFileSync(path.join(root, "supabase/migrations/20261031090000_cue_note_fence.sql"), "utf8");
const code = sql.replace(/--.*$/gm, "");
const regression = readFileSync(path.join(root, "supabase/tests/cue_note_fence.sql"), "utf8");
const client = readFileSync(path.join(root, "lib/server/live-cue-note.ts"), "utf8");

describe("cue note fence migration (static source checks, not database proof)", () => {
  it("is additive, one transaction, and only the service role may call it", () => {
    expect(code).toMatch(/^\s*begin;/m);
    expect(code).toMatch(/commit;\s*$/);
    expect(code).not.toMatch(/drop table|drop column|truncate|alter table/i);
    expect(code).toMatch(/revoke all on function apply_cue_note\([^)]*\) from public, anon, authenticated/);
    expect(code).toMatch(/grant execute on function apply_cue_note\([^)]*\) to service_role/);
  });
  it("locks the cue row, checks event + show + version, and writes the note and receipt in the same function", () => {
    expect(code).toMatch(/from programs where id = p_program_id and event_id = p_event_id for share/);
    expect(code).toMatch(/cue\.session_id is distinct from p_expected_session_id or cue\.version <> p_expected_program_version/);
    expect(code).toMatch(/where event_id = p_event_id and version = p_expected_version/);
    expect(code).toMatch(/insert into live_command_receipts/);
  });
  it("the lock comes BEFORE the check and the write", () => {
    const lock = code.indexOf("for share");
    expect(lock).toBeGreaterThan(0);
    expect(code.indexOf("cue_changed")).toBeGreaterThan(lock);
    expect(code.indexOf("update live_state")).toBeGreaterThan(lock);
  });
  it("the client wrapper sends exactly the parameters the function declares", () => {
    const declared = [...code.matchAll(/^\s+(p_\w+)\s/gm)].map((m) => m[1]);
    const sent = [...client.matchAll(/^\s+(p_\w+):/gm)].map((m) => m[1]);
    expect(sent.sort()).toEqual(declared.sort());
  });
  it("the regression script says it is NOT RUN and covers move, deletion, stale live version, replay and privileges", () => {
    expect(regression).toMatch(/NOT RUN/);
    for (const needle of ["cue_changed", "cue_missing", "conflict", "replayed", "mismatch", "has_function_privilege"]) expect(regression).toContain(needle);
  });
});
