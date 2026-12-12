import { describe, expect, it } from "vitest";
import { KINDS, KIND_IDS, type Kind } from "@/lib/domain/ops-records";
import { changedFields, checkWrite, type WriteActor } from "@/lib/domain/record-lifecycle";

// R1 F2: the write rules are one table applied to EVERY kind, so they are swept over every kind here rather than spot-checked on four.
const spec = (k: Kind) => KINDS[k] as { states?: readonly string[]; transitions?: Record<string, readonly string[]>; systemOnly?: boolean; write: string };
const crew: WriteActor = { userId: "crew", manager: false, planEdit: false };
const mgr: WriteActor = { userId: "mgr", manager: true, planEdit: true };
const rec = (kind: Kind, state: string | null, createdBy: string | null = "someone") => ({ kind, state, createdBy, data: {} });

describe("record write rules over every kind", () => {
  it("system-only kinds can never be edited, moved or removed through the generic path, by anyone", () => {
    const system = KIND_IDS.filter((k) => spec(k).systemOnly);
    expect(system.sort()).toEqual(["doc_ack", "notification"]);
    for (const k of system) for (const a of [crew, mgr]) {
      expect(checkWrite(rec(k, spec(k).states?.[0] ?? null), { kind: "edit", fields: ["x"] }, a)).toMatchObject({ ok: false, code: "system_only" });
      expect(checkWrite(rec(k, spec(k).states?.[0] ?? null), { kind: "move", to: "read" }, a)).toMatchObject({ ok: false, code: "system_only" });
      expect(checkWrite(rec(k, spec(k).states?.[0] ?? null), { kind: "remove" }, a)).toMatchObject({ ok: false, code: "system_only" });
      expect(checkWrite(rec(k, spec(k).states?.[0] ?? null), { kind: "move", to: "read" }, a, "command").ok).toBe(true); // the dedicated command may
    }
  });
  it("a record in a final state (no way out, not its first state) cannot be edited, for every kind that has states", () => {
    for (const k of KIND_IDS) {
      const s = spec(k);
      if (!s.states || !s.transitions || s.systemOnly) continue;
      for (const st of s.states) {
        const final = st !== s.states[0] && (s.transitions[st] ?? []).length === 0;
        const v = checkWrite(rec(k, st, "mgr"), { kind: "edit", fields: ["__none__"] }, mgr);
        // fields that are IMMUTABLE are refused first; a made-up field only reaches the frozen rule
        expect(v.ok, `${k}/${st}`).toBe(!final);
      }
    }
  });
  it("kinds written with a lightweight capability belong to their author plus managers for edit and remove, for every such kind", () => {
    const light = KIND_IDS.filter((k) => ["readiness.assert", "live.call"].includes(spec(k).write) && !spec(k).systemOnly);
    expect(light.length).toBeGreaterThan(3);
    for (const k of light) {
      const first = spec(k).states?.[0] ?? null;
      expect(checkWrite(rec(k, first, "someone"), { kind: "edit", fields: ["__none__"] }, crew), k).toMatchObject({ ok: false, code: "not_yours" });
      expect(checkWrite(rec(k, first, "someone"), { kind: "remove" }, crew), k).toMatchObject({ ok: false, code: "not_yours" });
      expect(checkWrite(rec(k, first, "crew"), { kind: "edit", fields: ["__none__"] }, crew).ok, k).toBe(true);
      expect(checkWrite(rec(k, first, "someone"), { kind: "edit", fields: ["__none__"] }, mgr).ok, k).toBe(true);
    }
  });
  it("evidence of a decision is not removable once decided", () => {
    for (const [k, st] of [["assignment_offer", "offered"], ["assignment_offer", "accepted"], ["tech_doc", "approved"], ["substitution", "approved"], ["proposal", "accepted"], ["resolution_option", "chosen"], ["template", "published"]] as const)
      expect(checkWrite(rec(k, st, "mgr"), { kind: "remove" }, mgr), `${k}/${st}`).toMatchObject({ ok: false, code: "not_removable" });
    for (const [k, st] of [["assignment_offer", "draft"], ["tech_doc", "draft"], ["substitution", "proposed"], ["proposal", "open"]] as const)
      expect(checkWrite(rec(k, st, "mgr"), { kind: "remove" }, mgr).ok, `${k}/${st}`).toBe(true);
  });
  it("what a record is about is fixed: identity fields cannot change on any kind that declares them", () => {
    for (const [k, f] of [["proposal", "cueId"], ["proposal", "was"], ["show_info", "showId"], ["timing_rule", "cueId"], ["resolution_option", "requirementId"], ["substitution", "requirementId"], ["media_tech", "assetId"], ["comment", "targetId"], ["rehearsal_note", "cueId"], ["script_block", "cueId"]] as const)
      expect(checkWrite(rec(k, spec(k).states?.[0] ?? null, "mgr"), { kind: "edit", fields: [f] }, mgr), `${k}.${f}`).toMatchObject({ ok: false, code: "immutable_field" });
  });
  it("only a command may accept a proposal; an approved document edited in meaning goes back to draft; changedFields sees only real changes", () => {
    expect(checkWrite(rec("proposal", "open", "mgr"), { kind: "move", to: "accepted" }, mgr)).toMatchObject({ ok: false, code: "reserved_move" });
    expect(checkWrite(rec("proposal", "open", "mgr"), { kind: "move", to: "accepted" }, mgr, "command").ok).toBe(true);
    expect(checkWrite(rec("tech_doc", "approved", "mgr"), { kind: "edit", fields: ["url"] }, mgr)).toEqual({ ok: true, invalidateTo: "draft" });
    expect(checkWrite(rec("tech_doc", "approved", "mgr"), { kind: "edit", fields: ["accessible"] }, mgr)).toEqual({ ok: true });
    expect(changedFields({ a: 1, b: [1] }, { a: 1, b: [1], c: 2 })).toEqual(["c"]);
  });
  it("R2-F3: moves obey ownership on every author-owned stateful kind; commands and the assignee exception are explicit", () => {
    const light = KIND_IDS.filter((k) => ["readiness.assert", "live.call"].includes(spec(k).write) && spec(k).states && !spec(k).systemOnly && k !== "proposal");
    expect(light.length).toBe(5);
    for (const k of light) {
      const to = spec(k).transitions![spec(k).states![0]][0];
      expect(checkWrite(rec(k, spec(k).states![0], "someone"), { kind: "move", to }, crew), k).toMatchObject({ ok: false, code: "not_yours" });
      expect(checkWrite(rec(k, spec(k).states![0], "crew"), { kind: "move", to }, crew).ok, k).toBe(true);
      expect(checkWrite(rec(k, spec(k).states![0], "someone"), { kind: "move", to }, mgr).ok, k).toBe(true);
      expect(checkWrite(rec(k, spec(k).states![0], "someone"), { kind: "move", to }, crew, "command").ok, k).toBe(true);
    }
    expect(checkWrite({ ...rec("task", "open", "someone"), data: { ownerUserId: "crew" } }, { kind: "move", to: "doing" }, crew).ok).toBe(true);
  });
});
