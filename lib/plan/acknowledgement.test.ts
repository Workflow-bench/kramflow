import { describe, expect, it } from "vitest";
import { ackStatus, ackWording, advanceAck, isAckState, type AckRecord } from "./acknowledgement";
import type { PlanDiff } from "./diff";

const diff = (consequential: number): PlanDiff => ({ identical: consequential === 0, schema: null, sessions: [], sections: [], cues: [], summary: { added: 0, removed: 0, moved: 0, changed: consequential, consequential, minor: 0 } });
const latest = { issueId: "i3", versionNumber: 3 };
const rec = (issueId: string, versionNumber: number, state: AckRecord["state"], at: string | null = null): AckRecord => ({ issueId, versionNumber, state, at });

describe("acknowledgement states", () => {
  it("only three states, and they only move forward (a repeat or a step back changes nothing)", () => {
    expect(isAckState("acknowledged")).toBe(true);
    expect(isAckState("read")).toBe(false);
    expect(advanceAck(null, "delivered")).toBe("delivered");
    expect(advanceAck("delivered", "opened")).toBe("opened");
    expect(advanceAck("opened", "acknowledged")).toBe("acknowledged");
    expect(advanceAck("acknowledged", "opened")).toBe("acknowledged");
    expect(advanceAck("opened", "delivered")).toBe("opened");
    expect(advanceAck("opened", "opened")).toBe("opened");
  });
  it("delivered, opened and acknowledged are different statuses with different words", () => {
    const w = (s: ReturnType<typeof ackStatus>) => ackWording(s);
    const d = ackStatus([rec("i3", 3, "delivered")], latest, () => null);
    const o = ackStatus([rec("i3", 3, "opened")], latest, () => null);
    const a = ackStatus([rec("i3", 3, "acknowledged", "t")], latest, () => null);
    expect([d.kind, o.kind, a.kind]).toEqual(["delivered", "opened", "acknowledged"]);
    expect(w(d)).toContain("You have not opened or acknowledged it");
    expect(w(o)).toContain("You have not acknowledged it");
    expect(w(a)).toBe("You acknowledged version 3.");
  });
  it("no record at all: not delivered; nothing issued: says so", () => {
    expect(ackStatus([], latest, () => null)).toEqual({ kind: "not-delivered", version: 3 });
    expect(ackStatus([], null, () => null)).toEqual({ kind: "nothing-issued" });
  });
  it("an earlier acknowledgement does NOT carry over when the meaning changed: ask again with the count", () => {
    const s = ackStatus([rec("i1", 1, "acknowledged", "t")], latest, () => diff(2));
    expect(s).toEqual({ kind: "reack-needed", version: 3, ackedVersion: 1, consequential: 2 });
    expect(ackWording(s)).toContain("changes 2 things that matter");
  });
  it("an earlier acknowledgement stands when nothing consequential changed, and names the version it was for", () => {
    const s = ackStatus([rec("i1", 1, "acknowledged", "t")], latest, () => diff(0));
    expect(s).toEqual({ kind: "standing", version: 3, ackedVersion: 1, at: "t" });
    expect(ackWording(s)).toContain("You acknowledged version 1.");
  });
  it("an unknown comparison fails toward asking again, never toward looking current", () => {
    expect(ackStatus([rec("i1", 1, "acknowledged")], latest, () => null)).toMatchObject({ kind: "reack-needed", ackedVersion: 1 });
  });
  it("the newest acknowledged earlier version is the one compared; opening the new version keeps the re-ask until they acknowledge it", () => {
    const seen: string[] = [];
    const s = ackStatus([rec("i1", 1, "acknowledged"), rec("i2", 2, "acknowledged"), rec("i3", 3, "opened")], latest, (id) => (seen.push(id), diff(1)));
    expect(seen).toEqual(["i2"]);
    expect(s).toMatchObject({ kind: "reack-needed", ackedVersion: 2 });
    expect(ackStatus([rec("i1", 1, "acknowledged"), rec("i3", 3, "acknowledged", "t")], latest, () => diff(5))).toMatchObject({ kind: "acknowledged", version: 3 });
  });
});

describe("wording for someone else", () => {
  it("never says 'you' and keeps the same distinctions", async () => {
    const { ackWordingAbout } = await import("./acknowledgement");
    for (const s of [
      { kind: "not-delivered", version: 3 }, { kind: "delivered", version: 3 }, { kind: "opened", version: 3 }, { kind: "acknowledged", version: 3, at: null },
      { kind: "standing", version: 3, ackedVersion: 1, at: null }, { kind: "reack-needed", version: 3, ackedVersion: 1, consequential: 2 },
    ] as const) expect(ackWordingAbout(s)).not.toMatch(/\byou\b/i);
    expect(ackWordingAbout({ kind: "opened", version: 3 })).toBe("Opened version 3. Not acknowledged.");
  });
});
