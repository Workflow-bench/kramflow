import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// STATIC source checks on the prepared SQL. They do NOT prove database behaviour: nothing runs against Postgres and the
// migration is unapplied. The real checks are in supabase/tests/live_execution.sql (NOT RUN, needs an isolated database).
const root = path.resolve(__dirname, "../..");
const sql = readFileSync(path.join(root, "supabase/migrations/20261030090000_live_execution.sql"), "utf8");
const code = sql.replace(/--.*$/gm, "");
const regression = readFileSync(path.join(root, "supabase/tests/live_execution.sql"), "utf8");

describe("live execution migration (static source checks, not database proof)", () => {
  it("is additive and one transaction", () => {
    expect(code).toMatch(/^\s*begin;/m);
    expect(code).toMatch(/commit;\s*$/);
    expect(code).not.toMatch(/drop table|drop column|truncate|alter table (?!run_events|outbox)/i);
  });
  it("the log is append-only: update and delete are both rejected by trigger", () => {
    expect(code).toMatch(/create trigger run_events_no_update before update on run_events/);
    expect(code).toMatch(/create trigger run_events_no_delete before delete on run_events/);
    expect(code).toMatch(/raise exception 'run_events is append-only'/);
  });
  it("a correction points at a real record, and a command id is logged once per kind of fact", () => {
    expect(code).toMatch(/corrects_event_id uuid references run_events\(id\) on delete cascade/);
    expect(code).toMatch(/create unique index if not exists run_events_command_once_idx/);
  });
  it("a delete is refused only while its event exists, so deleting an event still works; the regression covers it", () => {
    expect(code).toMatch(/if tg_op = 'DELETE' and not exists \(select 1 from events where id = old\.event_id\) then\s+return old;/);
    expect(regression).toContain("FAIL deleting the event left");
  });
  it("members can read the log; the browser role cannot write it; the outbox is closed to browser roles", () => {
    expect(code).toMatch(/create policy "event members read run_events" on run_events for select to authenticated using \(has_event_access\(event_id\)\)/);
    expect(code).toMatch(/revoke insert, update, delete on run_events from authenticated/);
    expect(code).toMatch(/revoke all on outbox from anon, authenticated/);
  });
  it("kinds are exactly the facts the code writes", () => {
    const kinds = /check \(kind in \(([^)]*)\)\)/.exec(code)![1].replace(/'/g, "").split(",").map((s) => s.trim());
    expect(kinds.sort()).toEqual(["arrival", "command", "correction", "cut", "departure", "jump", "note", "observed", "response", "skip", "standby"].sort());
  });
  it("the SQL regression exists, says it was NOT RUN, and covers append-only, corrections, duplicate commands and the outbox", () => {
    expect(regression).toMatch(/NOT RUN/);
    for (const n of ["FAIL run_events update was allowed", "FAIL run_events delete was allowed", "FAIL a duplicate command record was allowed", "FAIL browser role can read the outbox"]) expect(regression).toContain(n);
  });
});
