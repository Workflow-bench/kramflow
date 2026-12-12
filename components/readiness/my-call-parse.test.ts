import { describe, expect, it } from "vitest";
import { parseBriefing, parseMe } from "./my-call-parse";
import { parseCommand } from "@/lib/domain/requirements-input";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const call = { assignmentId: U(10), requirementId: U(1), role: "Camera", department: null, callTime: null, callLocation: null, releaseTime: null, state: "invited", responseOwed: "accept", change: null };
const asg = { id: U(10), label: "Me", callTime: null, callLocation: null, releaseTime: null, callVersion: 1, invitedAt: null, response: null, issuedVersion: null, acknowledgedVersion: null };
const good = () => ({ ok: true, enabled: true, userId: "u1", serverNow: "2026-11-06T10:00:00Z", planVersion: null, linked: true, next: call, calls: [call], appearances: [], assignments: [asg], essentials: [] });

describe("parseMe: the personal answer is checked before it is drawn or kept", () => {
  it("accepts a full answer, a not-linked answer, and 'not set up'", () => {
    expect(parseMe(good(), "u1")).toMatchObject({ off: false });
    expect(parseMe({ ...good(), linked: false, next: null, calls: [], assignments: [] }, "u1")).toMatchObject({ off: false });
    expect(parseMe({ ok: true, enabled: false }, "u1")).toEqual({ off: true });
  });
  it("rejects what would crash or mislead, each with a reason", () => {
    const bad: unknown[] = [null, {}, { ok: true }, { ok: true, enabled: true }, { ...good(), userId: "other" }, { ...good(), userId: undefined }, { ...good(), calls: undefined }, { ...good(), assignments: {} },
      { ...good(), essentials: [{}] }, { ...good(), serverNow: "x" }, { ...good(), next: { ...call, state: "nope" } }, { ...good(), calls: [{ ...call, role: 5 }] }, { ...good(), assignments: [] },
      { ...good(), callChanges: { x: { sentence: 1 } } }, { ...good(), appearances: [{ assignmentId: "a" }] }];
    for (const b of bad) expect(parseMe(b, "u1"), JSON.stringify(b)?.slice(0, 80)).toHaveProperty("error");
  });
});
describe("parseBriefing", () => {
  it("accepts a summary with items and rejects bad shapes", () => {
    expect(parseBriefing({ ok: true, summary: "x", items: [{ name: "n", text: "t", action: null }] })).toMatchObject({ summary: "x" });
    for (const b of [null, { ok: true }, { ok: true, summary: 3 }, { ok: true, summary: "x", items: [{}] }, { ok: false, summary: "x" }]) expect(parseBriefing(b)).toBeNull();
  });
});
describe("call.respond contract: the displayed call version is required", () => {
  const base = { op: "call.respond", assignmentId: U(10), response: "accepted" };
  it("is refused without or with a bad version, and carried through when valid", () => {
    for (const v of [undefined, null, "1", 0, -1, 1.5]) expect(parseCommand({ ...base, callVersion: v }).ok).toBe(false);
    expect(parseCommand(base).ok).toBe(false);
    expect(parseCommand({ ...base, callVersion: 2 })).toMatchObject({ ok: true, cmd: { op: "call.respond", callVersion: 2 } });
  });
});
