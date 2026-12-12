import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// STATIC source checks on prepared SQL. Nothing here runs against Postgres and
// the migration is unapplied, so none of this is database proof. The real
// checks are in supabase/tests/cue_import_merge.sql (also unrun).
const root = path.resolve(__dirname, "../..");
const sql = readFileSync(path.join(root, "supabase/migrations/20261027090000_cue_import_merge_and_mappings.sql"), "utf8");
const code = sql.replace(/--.*$/gm, "");
const regression = readFileSync(path.join(root, "supabase/tests/cue_import_merge.sql"), "utf8");

describe("prepared merge/mapping migration (static source checks, not database proof)", () => {
  it("is additive and says plainly that it is unapplied", () => {
    expect(sql).toMatch(/PREPARED, NOT APPLIED, NOT RUN/);
    expect(code).not.toMatch(/drop table|drop column|alter table programs (drop|alter column)|delete from programs|truncate/i);
    expect(code).toMatch(/alter table programs add column if not exists external_ref text/);
  });
  it("keeps the caller trust boundary of import_cue_sheet: actor check, pinned search_path, service role only", () => {
    expect(code).toMatch(/security definer\s+set search_path = public, pg_temp/);
    expect(code).toMatch(/e\.owner_id = p_actor_id/);
    expect(code).toMatch(/c\.role = 'editor' and c\.status = 'accepted'/);
    expect(code).toMatch(/revoke all on function public\.merge_cue_sheet_session\(uuid, uuid, text, jsonb\) from public, anon, authenticated/);
    expect(code).toMatch(/grant execute on function public\.merge_cue_sheet_session\(uuid, uuid, text, jsonb\) to service_role/);
  });
  it("only touches cues of the named session of this event, and never deletes or moves anything", () => {
    expect(code).toMatch(/s\.id = p_session_id and s\.event_id = p_event_id/);
    expect(code).toMatch(/p\.id = v_id and p\.session_id = p_session_id/);
    const fn = code.slice(code.indexOf("create or replace function public.merge_cue_sheet_session"), code.indexOf("revoke all on function"));
    expect(fn).not.toMatch(/\bdelete\b/i);
    // A created cue carries this event's id (programs.event_id is NOT NULL); the regression run found it missing.
    expect(fn).toMatch(/insert into programs \(\s*sort_order, event_id, session_id,/);
    expect(fn).toMatch(/values \(\s*v_next, p_event_id, p_session_id,/);
    expect(fn).not.toMatch(/sort_order\s*=\s*(case|p\.sort_order\s*[+-])/); // updates never renumber
    expect(fn).not.toMatch(/partition/i); // sections are not part of a merge
  });
  it("writes only whitelisted columns, and only those present in a row", () => {
    const allowed = /v_allowed text\[\] := array\[([\s\S]*?)\];/.exec(code)![1];
    for (const col of ["name", "start_time", "duration", "status", "presenter", "remarks", "color_tag"]) expect(allowed).toContain(`'${col}'`);
    for (const forbidden of ["sort_order", "session_id", "id", "version", "partition_id", "external_ref"]) expect(allowed).not.toContain(`'${forbidden}'`);
    const updates = (code.match(/case when v_fields \? '/g) ?? []).length;
    expect(updates).toBeGreaterThanOrEqual(22); // one guarded assignment per allowed column
  });
  it("refuses a repeated target, and the whole call is one transaction (a single plpgsql function inside begin/commit)", () => {
    expect(code).toMatch(/raise exception 'duplicate_target'/);
    expect(code.trim().startsWith("begin;")).toBe(true);
    expect(code.trim().endsWith("commit;")).toBe(true);
  });
  it("saved mappings are event-scoped and member-readable; no organization layer is invented", () => {
    expect(code).toMatch(/event_id uuid not null references events\(id\) on delete cascade/);
    expect(code).toMatch(/has_event_access\(event_id\)/);
    expect(code).not.toMatch(/organi[sz]ation_id|create table[^;]*organi[sz]ation/i);
  });
  it("ships a database regression script covering the contract, marked unrun", () => {
    for (const needle of ["FAIL cross-session id was accepted", "FAIL a session of another event was accepted", "FAIL duplicate target accepted", "FAIL non-whitelisted column accepted", "FAIL stranger accepted", "FAIL a failed call left a partial update", "NOT RUN"]) {
      expect(regression).toContain(needle);
    }
    expect(regression.trim().endsWith("rollback;")).toBe(true);
  });
});
