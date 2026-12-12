import { describe, expect, it } from "vitest";
import { canMove, canSee, initialState, isKind, KIND_IDS, KINDS, needsReason, validateData, visibilityOf } from "./ops-records";

describe("validateData", () => {
  it("accepts a valid availability record and trims text", () => {
    const r = validateData("availability", { person: "  Ana  ", from: "2026-11-01T08:00:00Z", to: "2026-11-01T17:00:00Z", status: "available" });
    expect(r).toEqual({ ok: true, data: { person: "Ana", from: "2026-11-01T08:00:00Z", to: "2026-11-01T17:00:00Z", status: "available" } });
  });
  it("names every missing required field and every unknown field", () => {
    const r = validateData("availability", { status: "maybe", extra: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["extra", "from", "person", "status", "to"]);
  });
  it("rejects an end before the start, control characters, wrong types and oversized text", () => {
    expect(validateData("break_plan", { person: "A", start: "2026-11-01T10:00:00Z", end: "2026-11-01T09:00:00Z" }).ok).toBe(false);
    expect(validateData("task", { title: "a\u0000b" }).ok).toBe(false);
    expect(validateData("task", { title: 5 }).ok).toBe(false);
    expect(validateData("task", { title: "x".repeat(161) }).ok).toBe(false);
    expect(validateData("resource_item", { label: "Cable", mode: "bulk", quantity: -1 }).ok).toBe(false);
    expect(validateData("task", null).ok).toBe(false);
  });
  it("bounds lists and total size", () => {
    expect(validateData("prep_checklist", { role: "Audio", items: Array.from({ length: 51 }, (_, i) => `i${i}`) }).ok).toBe(false);
    expect(validateData("prep_checklist", { role: "Audio", items: ["Check the mic"] }).ok).toBe(true);
  });
  it("never lets markup through as anything but text (kept as typed, rendered as text by the UI)", () => {
    const r = validateData("comment", { targetKind: "cue", targetId: "c1", body: "<script>x</script>" });
    expect(r.ok && r.data.body).toBe("<script>x</script>");
  });
});

describe("lifecycle", () => {
  it("every kind with states has a transition table covering every state and only known targets", () => {
    for (const id of KIND_IDS) {
      const s = KINDS[id] as { states?: readonly string[]; transitions?: Record<string, readonly string[]> };
      if (!s.states) continue;
      expect(Object.keys(s.transitions ?? {}).sort(), id).toEqual([...s.states].sort());
      for (const to of Object.values(s.transitions ?? {}).flat()) expect(s.states, `${id}->${to}`).toContain(to);
    }
  });
  it("starts at the first state and allows only listed moves", () => {
    expect(initialState("assignment_offer")).toBe("draft");
    expect(initialState("availability")).toBeNull();
    expect(canMove("assignment_offer", "draft", "offered")).toBe(true);
    expect(canMove("assignment_offer", "draft", "confirmed")).toBe(false);
    expect(canMove("assignment_offer", "declined", "offered")).toBe(false);
    expect(canMove("availability", null, "x")).toBe(false);
  });
  it("irreversible moves need a reason", () => {
    expect(needsReason("exception", "closed")).toBe(true);
    expect(needsReason("exception", "accepted")).toBe(false);
    expect(needsReason("assignment_offer", "no_show")).toBe(true);
  });
});

describe("visibility", () => {
  const offer = (state: string, userId?: string) => ({ kind: "assignment_offer" as const, state, createdBy: "mgr", data: userId ? { userId } : {} });
  it("a draft offer is private to managers and its author", () => {
    expect(visibilityOf("assignment_offer", "draft")).toBe("managers");
    expect(canSee(offer("draft", "crew"), { userId: "crew", manager: false })).toBe(false);
    expect(canSee(offer("draft", "crew"), { userId: "x", manager: true })).toBe(true);
    expect(canSee(offer("draft"), { userId: "mgr", manager: false })).toBe(true);
  });
  it("an issued offer reaches only the addressee (and managers), not other crew", () => {
    expect(canSee(offer("offered", "crew"), { userId: "crew", manager: false })).toBe(true);
    expect(canSee(offer("offered", "crew"), { userId: "other", manager: false })).toBe(false);
  });
  it("availability and credentials are managers-only; resources are event-wide", () => {
    expect(canSee({ kind: "availability", state: null, createdBy: "m", data: {} }, { userId: "u", manager: false })).toBe(false);
    expect(canSee({ kind: "resource_item", state: null, createdBy: "m", data: {} }, { userId: "u", manager: false })).toBe(true);
  });
  it("kind guard", () => {
    expect(isKind("task")).toBe(true);
    expect(isKind("__proto__")).toBe(false);
    expect(isKind("constructor")).toBe(false);
  });
});

describe("cross-field rules", () => {
  it("a serialized unit needs one serial; counted stock needs a quantity and no serial", () => {
    expect(validateData("resource_item", { label: "Mic 7", mode: "serialized" }).ok).toBe(false);
    expect(validateData("resource_item", { label: "Mic 7", mode: "serialized", serial: "SN1", quantity: 3 }).ok).toBe(false);
    expect(validateData("resource_item", { label: "Mic 7", mode: "serialized", serial: "SN1" }).ok).toBe(true);
    expect(validateData("resource_item", { label: "Gaff tape", mode: "bulk" }).ok).toBe(false);
    expect(validateData("resource_item", { label: "Gaff tape", mode: "bulk", quantity: 12 }).ok).toBe(true);
    expect(validateData("resource_item", { label: "Gaff tape", mode: "bulk", quantity: 12, serial: "x" }).ok).toBe(false);
  });
  it("a substitute differs from the original; a cue does not depend on itself", () => {
    expect(validateData("substitution", { requirementId: "r", original: "SM58", substitute: " sm58 ", reason: "none left" }).ok).toBe(false);
    expect(validateData("stage_clear", { fromCue: "c1", toCue: "c1", what: "Piano" }).ok).toBe(false);
  });
});
