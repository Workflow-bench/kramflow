import { describe, expect, it } from "vitest";
import { DEGRADED_POLICY, degradedState } from "./degraded-policy";

const ok = { connection: "connected" as const, liveKnown: true, authorityUnknown: false, unresolvedCommands: 0 };
describe("degraded-operation policy", () => {
  it("connected and sure: commands allowed, nothing to say", () => {
    expect(degradedState(ok)).toMatchObject({ mode: "normal", commandsAllowed: true, reasons: [], recovery: "" });
  });
  it("offline, reconnecting, not-yet-read, catching up and authority unknown each STOP commands, name why, and give the way out", () => {
    for (const [over, mode] of [
      [{ connection: "disconnected" as const }, "offline"],
      [{ connection: "reconnecting" as const }, "uncertain"],
      [{ liveKnown: false }, "uncertain"],
      [{ catchingUp: true }, "catching-up"],
      [{ authorityUnknown: true }, "uncertain"],
    ] as const) {
      const s = degradedState({ ...ok, ...over });
      expect(s.commandsAllowed, JSON.stringify(over)).toBe(false);
      expect(s.mode).toBe(mode);
      expect(s.reasons.length).toBeGreaterThan(0);
      expect(s.recovery).toMatch(/emergency pack/);
    }
  });
  it("an unresolved command does not stop commands (the server and the unresolved banner handle it) but is named", () => {
    const s = degradedState({ ...ok, unresolvedCommands: 1 });
    expect(s.commandsAllowed).toBe(true);
    expect(s.headline).toMatch(/no confirmed outcome/);
  });
  it("the policy says plainly that nothing is queued", () => {
    expect(DEGRADED_POLICY.find((p) => p.heading === "Is never queued")!.text).toMatch(/No live command waits for later/);
    expect(DEGRADED_POLICY.map((p) => p.heading)).toEqual(["Stays readable", "Is never queued", "Is stopped", "How to recover", "If it stays down"]);
  });
});
