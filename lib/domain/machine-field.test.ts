import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { attemptStateOf, canMove, carriesAutomation, plainState } from "./machine-actions";
import { FIELD_OWNERSHIP, ownerOf, validateOwnership } from "./field-ownership";

describe("cue, binding and command attempt stay apart", () => {
  it("'accepted' is never 'done': only a device confirmation says so, and an unknown outcome cannot jump to it", () => {
    expect(plainState("accepted")).toContain("Not confirmed by any device");
    expect(plainState("device-confirmed")).toBe("Confirmed by the device.");
    expect(canMove("accepted", "device-confirmed")).toBe(true);
    expect(canMove("unknown", "device-confirmed")).toBe(false);
    expect(canMove("pending", "device-confirmed")).toBe(false);
    expect(canMove("rejected", "accepted")).toBe(false);
    expect(canMove("device-confirmed", "failed")).toBe(false);
  });
  it("the live command client's outcomes map without being upgraded", () => {
    expect(attemptStateOf(null)).toBe("pending");
    expect(attemptStateOf({ kind: "accepted", commandId: "c", noop: false, replayed: false, idempotent: true })).toBe("accepted");
    expect(attemptStateOf({ kind: "rejected", status: 423, code: null, message: "" })).toBe("rejected");
    expect(attemptStateOf({ kind: "unknown", why: "network" })).toBe("unknown");
  });
  it("a cue row carries no automation: the real Program shape and the programs row have none of the binding fields", () => {
    expect(carriesAutomation({ id: "c", title: "Welcome", presenter: null })).toBe(false);
    expect(carriesAutomation({ id: "c", binding_id: "b" })).toBe(true);
    const src = readFileSync(path.resolve(__dirname, "../types.ts"), "utf8");
    const program = src.slice(src.indexOf("export interface Program {"), src.indexOf("export interface Partition"));
    for (const k of ["deviceKey", "bindingId", "command", "automation"]) expect(program).not.toContain(k);
  });
});

describe("field ownership contract", () => {
  it("every entry states scope, direction, groups, staleness, failure behaviour and unknown-outcome handling", () => {
    for (const o of FIELD_OWNERSHIP) expect(validateOwnership(o), o.key).toEqual([]);
  });
  it("every way data enters the plan has an entry (importers and editing)", () => {
    const keys = FIELD_OWNERSHIP.map((o) => o.key);
    for (const k of ["manual-edit", "excel-import", "csv-import", "ai-import", "issued-versions", "live-state", "device-adapters"]) expect(keys).toContain(k);
    // the importers that exist in the code base are all covered
    expect(readFileSync(path.resolve(__dirname, "../../components/cue-sheet/upload-panel.tsx"), "utf8")).toContain("/api/cue-sheet/upload");
    expect(readFileSync(path.resolve(__dirname, "../../components/cue-sheet/csv-import-panel.tsx"), "utf8")).toContain("/api/cue-sheet/import");
    expect(readFileSync(path.resolve(__dirname, "../../components/forms/ai-import-panel.tsx"), "utf8")).toContain("/api/ai/cue-sheet-import");
  });
  it("answers per field, and refuses to guess for an uncovered one", () => {
    expect(ownerOf("excel-import", "presenter")).toBe("external");
    expect(ownerOf("manual-edit", "anything")).toBe("kramflow");
    expect(ownerOf("live-state", "timer")).toBe("kramflow");
    expect(ownerOf("excel-import", "props")).toBeNull();
    expect(ownerOf("nope", "x")).toBeNull();
  });
  it("an incomplete entry is reported", () => {
    expect(validateOwnership({ key: "x", label: "X", scope: "", direction: "inbound-once", groups: [], staleAfterMs: null, onFailure: "", unknownOutcomeHandled: false })).toEqual(expect.arrayContaining(["scope not stated", "no field groups", "failure behaviour not stated", "unknown outcomes not handled"]));
  });
});
