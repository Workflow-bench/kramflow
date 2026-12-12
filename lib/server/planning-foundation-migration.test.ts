import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// STATIC source checks on the prepared SQL. These do NOT prove database behaviour: nothing here runs against Postgres and
// the migration is unapplied. The real checks are in supabase/tests/planning_foundation.sql, which needs an isolated,
// separately authorized database. KF-287 stays open until that script has been run.
const root = path.resolve(__dirname, "../..");
const sql = readFileSync(path.join(root, "supabase/migrations/20261029090000_planning_foundation.sql"), "utf8");
const code = sql.replace(/--.*$/gm, "");
const regression = readFileSync(path.join(root, "supabase/tests/planning_foundation.sql"), "utf8");

describe("planning foundation migration (static source checks, not database proof)", () => {
  it("is one transaction and additive: nothing is dropped except its own policies, triggers and constraints", () => {
    expect(code).toMatch(/^\s*begin;/m);
    expect(code).toMatch(/commit;\s*$/);
    const drops = [...code.matchAll(/drop\s+(\w+)/gi)].map((m) => m[1].toLowerCase());
    expect(drops.filter((d) => !["policy", "trigger", "constraint"].includes(d))).toEqual([]);
    expect(code).not.toMatch(/drop table|drop column|truncate|delete from (?!program_contacts|event_collaborators)/i);
  });
  it("every new table has row level security on", () => {
    for (const t of ["program_contacts", "runs", "plan_acknowledgements", "record_lineage", "event_member_scopes"]) {
      expect(code, t).toMatch(new RegExp(`alter table ${t} enable row level security`));
    }
  });
  it("the contact trigger clears an explicit null/blank, and the backfill switches the trigger off around its own clear", () => {
    expect(code).toMatch(/elsif tg_op = 'UPDATE' then\s+delete from program_contacts where program_id = new\.id/);
    expect(code).toMatch(/alter table programs disable trigger programs_move_contact_trg;\s*update programs set presenter_contact = null where presenter_contact is not null;\s*alter table programs enable trigger programs_move_contact_trg;/);
  });
  it("a trigger keeps cancellation metadata consistent with status, and the SQL regression covers it", () => {
    expect(code).toMatch(/create trigger programs_cancel_consistency_trg\s+before insert or update of status, cancelled_at, cancel_reason on programs/);
    expect(code).toMatch(/if new\.status is distinct from 'cut' then\s+new\.cancelled_at := null;\s+new\.cancel_reason := null;/);
    expect(regression).toContain("FAIL cancellation reason survived a status change away from cut");
  });
  it("the owner-transfer function is callable by the service role only", () => {
    expect(code).toMatch(/revoke all on function transfer_event_owner\(uuid, uuid, uuid\) from public, anon, authenticated/);
    expect(code).toMatch(/grant execute on function transfer_event_owner\(uuid, uuid, uuid\) to service_role/);
  });
  it("a show with runs cannot be hard-deleted (restrict), and at most one live run can be running per show", () => {
    expect(code).toMatch(/show_id text not null references sessions\(id\) on delete restrict/);
    expect(code).toMatch(/create unique index if not exists runs_one_running_live_idx on runs\(show_id\) where kind = 'live' and state = 'running'/);
  });
  it("the SQL regression script exists, says it was not run, and covers each risk named above", () => {
    expect(regression).toMatch(/NOT RUN/);
    for (const needle of ["FAIL a viewer can read contacts", "FAIL second running live run allowed", "FAIL transfer to a non-member", "FAIL clearing the contact left the restricted copy", "FAIL browser role can read event_member_scopes"]) {
      expect(regression, needle).toContain(needle);
    }
  });
  // Static only: the behaviour is proved by supabase/tests/planning_foundation.sql on a real Postgres.
  it("owner transfer supplies the previous owner's email from auth.users, refuses without one, and never loosens invited_email", () => {
    const repair = readFileSync(path.join(root, "supabase/migrations/20261109090000_fix_transfer_event_owner.sql"), "utf8").replace(/--.*$/gm, "");
    for (const body of [code, repair]) {
      const fn = body.slice(body.indexOf("create or replace function transfer_event_owner"), body.indexOf("revoke all on function transfer_event_owner"));
      expect(fn).toMatch(/from auth\.users where id = p_from/);
      expect(fn).toMatch(/owner_email_unavailable/);
      expect(fn).toMatch(/insert into event_collaborators \(event_id, user_id, role, status, accepted_at, invited_email\)/);
      expect(fn.indexOf("owner_email_unavailable")).toBeLessThan(fn.indexOf("update events set owner_id"));
      expect(body).not.toMatch(/alter table event_collaborators[^;]*invited_email[^;]*drop not null/i);
      expect(body).toMatch(/grant execute on function transfer_event_owner\(uuid, uuid, uuid\) to service_role/);
      expect(body).not.toMatch(/grant[^;]*transfer_event_owner[^;]*(authenticated|anon|public)/i);
    }
  });
  it("refuses, rather than truncates, a contact longer than 200 characters", () => {
    expect(code).toMatch(/length\(btrim\(presenter_contact\)\) > 200/);
    expect(code.indexOf("planning_foundation refused")).toBeLessThan(code.indexOf("insert into program_contacts (program_id, event_id, presenter_contact)\nselect"));
  });
});
