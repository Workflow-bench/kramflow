import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// KF-263: the prepared (UNAPPLIED) migrations must not break an event that is running on the current schema.
// A static scan of the SQL text: it proves the shape of the files, not what Postgres will do. The actual rehearsal on a copy of
// real data is a listed manual step (docs/verification/ROLLOUT-AND-ROLLBACK.md). Nothing was applied anywhere.
const dir = join(process.cwd(), "supabase/migrations");
const FIRST_PREPARED = "20261026090000";
const files = readdirSync(dir).filter((f) => f >= FIRST_PREPARED && f.endsWith(".sql")).sort();
const strip = (sql: string) => sql.split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");
const sql = (f: string) => strip(readFileSync(join(dir, f), "utf8"));

describe("prepared migrations are additive (KF-263)", () => {
  // An exact list, so adding a prepared migration is a deliberate edit here (and gets the additive scan below), never an accident.
  it("finds exactly the prepared migrations", () => {
    expect(files).toEqual([
    "20261026090000_plan_issues.sql",
    "20261027090000_cue_import_merge_and_mappings.sql",
    "20261028090000_live_command_receipts.sql",
    "20261029090000_planning_foundation.sql",
    "20261030090000_live_execution.sql",
    "20261031090000_cue_note_fence.sql",
    "20261101090000_show_readiness.sql",
    "20261102090000_p2_editorial.sql",
    "20261103090000_p2_ops_records.sql",
    "20261104090000_p2_display_fleet.sql",
    "20261105090000_p2_templates.sql",
    "20261106090000_p2_integrations.sql",
    "20261107090000_p2_group_cues.sql",
    "20261108090000_p2_control_state.sql",
    "20261109090000_fix_transfer_event_owner.sql",
    "20261110090000_auditorium_same_event.sql",
    "20261111090000_auditorium_event_move.sql",
    "20261112090000_settings_enablement_prereqs.sql",
    "20261112100000_auditorium_delete_restore.sql",
    "20261112110000_settings_enablement_hardening.sql",
    "20261113090000_collaborators_membership_safety.sql",
    "20261113100000_collaborators_invite_recheck_and_grant_subsets.sql",
    "20261117090000_connections_lifecycle_and_run_fence.sql",
    "20261118090000_external_api_credentials_lifecycle.sql",
    "20261119090000_external_api_replay_intent.sql",
    "20261120090000_device_control_lifecycle.sql",
    "20261123090000_device_control_run_fence.sql",
    "20261125090000_my_auth_sessions.sql",
    "20261202090000_my_auth_sessions_v2.sql",
    "20261209090000_event_delete_transfer_safety.sql",
    "20261210090000_release_access_hardening.sql",
    "20261211090000_import_cue_sheet_safeupdate.sql",
    "20261212090000_release_enablement_reconcile.sql", // 2026-12 release: re-applies two later hardening rules after the older feature files land on hosted
    "20261212100000_enablement_trigger_hardening.sql", // 2026-12 release: advisor findings on the newly enabled trigger functions
    "20261219090000_finished_position_survives_new_cues.sql", // 2026-12 release KF-11: a finished session stays finished when a cue is added (trigger on programs); dated before the KF-05 file so the upgrade job, which holds that one back, applies it first
    "20261220090000_trash_keeps_presenter_contact.sql", // 2026-12 release KF-05: group delete keeps the presenter contact in the Deleted-cues snapshot
    ]);
  });
  it.each(files)("%s drops no table, column or schema, and truncates nothing", (f) => {
    const s = sql(f);
    expect(s).not.toMatch(/\bdrop\s+table\b/i);
    expect(s).not.toMatch(/\bdrop\s+column\b/i);
    expect(s).not.toMatch(/\bdrop\s+schema\b/i);
    expect(s).not.toMatch(/\btruncate\b/i);
  });
  it.each(files)("%s does not rename or retype anything that exists", (f) => {
    const s = sql(f);
    expect(s).not.toMatch(/\brename\s+(to|column)\b/i);
    expect(s).not.toMatch(/\balter\s+column\b[^;]*\b(type|set\s+not\s+null)\b/i);
  });
  it.each(files)("%s can be re-run: tables, columns and functions are guarded, and it runs in one transaction", (f) => {
    const s = sql(f);
    for (const m of s.matchAll(/^\s*create\s+table\s+(?!if\s+not\s+exists)/gim)) throw new Error(`${f}: unguarded create table at ${m.index}`);
    for (const m of s.matchAll(/add\s+column\s+(?!if\s+not\s+exists)/gi)) throw new Error(`${f}: unguarded add column at ${m.index}`);
    for (const m of s.matchAll(/^\s*create\s+function\b/gim)) throw new Error(`${f}: create function without or replace at ${m.index}`);
    expect(s).toMatch(/^\s*begin;/im);
    expect(s).toMatch(/^\s*commit;/im);
  });
  it.each(files)("%s adds no NOT NULL column without a default to a table old code still writes", (f) => {
    const s = sql(f);
    for (const m of s.matchAll(/add\s+column\s+if\s+not\s+exists\s+\w+\s+[^,;]*?(?=,\s*add\s+column|;)/gi)) {
      const col = m[0];
      if (/not\s+null/i.test(col)) expect(col, `${f}: ${col.slice(0, 80)}`).toMatch(/default\b/i);
    }
  });
  it("the only existing-row data change is the contact move, and the copy is made before the original is cleared", () => {
    const planning = sql("20261029090000_planning_foundation.sql");
    const copy = planning.search(/insert\s+into\s+program_contacts[\s\S]*?from\s+programs/i);
    const clear = planning.search(/update\s+programs\s+set\s+presenter_contact\s*=\s*null/i);
    expect(copy).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(copy);
    for (const f of files) {
      // statements inside function bodies run later, on command, and are not a data migration
      const top = sql(f).replace(/\$\$[\s\S]*?\$\$/g, "");
      const updates = [...top.matchAll(/^\s*update\s+(\w+)\s+set\s/gim)].map((m) => m[1]);
      const deletes = [...top.matchAll(/^\s*delete\s+from\s+(\w+)/gim)].map((m) => m[1]);
      expect(updates, `${f} top-level updates`).toEqual(f === "20261029090000_planning_foundation.sql" ? ["programs"] : []);
      expect(deletes, `${f} top-level deletes`).toEqual([]);
    }
  });
  it("features stay off until the database is ready: the source still answers 501/503 instead of pretending", () => {
    const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
    expect(src("lib/server/readiness-commands.ts")).toMatch(/501/);
    expect(src("lib/server/live-action.ts")).toMatch(/cue_fence_unavailable[\s\S]*503/);
    expect(src("app/api/cue-sheet/export/route.ts")).toMatch(/501/);
  });
});
