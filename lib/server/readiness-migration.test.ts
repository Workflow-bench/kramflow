import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// STATIC source checks on the prepared SQL. They do NOT prove database behaviour: nothing runs against Postgres and the migration is
// unapplied. The real checks are in supabase/tests/show_readiness.sql (NOT RUN, needs an isolated database).
const root = path.resolve(__dirname, "../..");
const sql = readFileSync(path.join(root, "supabase/migrations/20261101090000_show_readiness.sql"), "utf8");
const code = sql.replace(/--.*$/gm, "");
const regression = readFileSync(path.join(root, "supabase/tests/show_readiness.sql"), "utf8");

describe("show readiness migration (static source checks, not database proof)", () => {
  it("is one transaction and drops no data", () => {
    expect(code).toMatch(/^\s*begin;/m);
    expect(code).toMatch(/commit;\s*$/);
    expect(code).not.toMatch(/drop table|drop column|truncate/i);
  });
  it("statements are append-only and flags/overrides need a reason", () => {
    expect(code).toMatch(/create trigger readiness_assertions_no_update before update/);
    expect(code).toMatch(/create trigger readiness_assertions_no_delete before delete/);
    expect(code).toMatch(/check \(outcome <> 'override' or \(note is not null and length\(btrim\(note\)\) >= 3\)\)/);
    expect(code).toMatch(/check \(outcome <> 'flagged' or/);
  });
  it("there is NO status column on requirements or assignments: readiness is derived, never stored", () => {
    const req = code.slice(code.indexOf("create table if not exists requirements"), code.indexOf("create table if not exists requirement_assignments"));
    const asg = code.slice(code.indexOf("create table if not exists requirement_assignments"), code.indexOf("create table if not exists readiness_assertions"));
    for (const body of [req, asg]) expect(body).not.toMatch(/\b(status|ready|readiness|state)\b\s+(text|boolean)/i);
  });
  it("contacts are in their own table, readable only by editors; no table can be written by an authenticated member", () => {
    expect(code).toMatch(/create policy "editors read person_contacts" on person_contacts for select to authenticated using \(has_event_edit_access\(event_id\)\)/);
    expect(code).toMatch(/revoke insert, update, delete on %I from authenticated/);
    for (const t of ["people", "person_contacts", "requirements", "requirement_assignments", "readiness_assertions", "media_assets", "event_essentials"]) expect(code).toContain(`'${t}'`);
    const people = code.slice(code.indexOf("create table if not exists people"), code.indexOf("create table if not exists person_contacts"));
    expect(people).not.toMatch(/phone|email/);
    const reqs = code.slice(code.indexOf("create table if not exists requirements"), code.indexOf("create table if not exists requirement_assignments"));
    expect(reqs).not.toMatch(/phone|email|mobile/);
  });
  it("statements bind to the assignment identity or record exactly which assignments a whole confirmation covered", () => {
    expect(code).toMatch(/assignment_identity text check \(length\(assignment_identity\) <= 40\)/);
    expect(code).toMatch(/covers jsonb check \(covers is null or jsonb_typeof\(covers\) = 'object'\)/);
    expect(code).toMatch(/check \(covers is null or \(outcome = 'confirmed' and assignment_id is null\)\)/);
    expect(code).toMatch(/check \(assignment_identity is null or assignment_id is not null\)/);
  });
  it("the statement write is one atomic function that locks and re-checks what the person viewed, and only the service role may call it", () => {
    expect(code).toMatch(/create or replace function apply_readiness_assertion\(/);
    for (const needle of ["from requirements where id = p_requirement_id and event_id = p_event_id for share", "x.version = a.version for share", "n <> p_roster_size", "m.version <> p_media_version", "jsonb_populate_record(null::readiness_assertions, p_row)"]) expect(code).toContain(needle);
    expect(code).toMatch(/revoke all on function apply_readiness_assertion\([^)]*\) from public, anon, authenticated/);
    expect(code).toMatch(/grant execute on function apply_readiness_assertion\([^)]*\) to service_role/);
    expect(code.indexOf("for share")).toBeLessThan(code.indexOf("insert into readiness_assertions select"));
    expect(regression).toContain("roster that grew was accepted");
  });
  it("scope shape is enforced and the specialist preset is allowed", () => {
    expect(code).toMatch(/check \(\(scope_level = 'event'\) = \(scope_id is null\)\)/);
    expect(code).toMatch(/role_preset in \([^)]*'specialist'\)/);
  });
  it("the regression script says it is NOT RUN and covers append-only, scope, contacts and the direct-write refusal", () => {
    expect(regression).toMatch(/NOT RUN/);
    for (const needle of ["restrict_violation", "check_violation", "person_contacts", "insufficient_privilege", "specialist"]) expect(regression).toContain(needle);
  });
});
