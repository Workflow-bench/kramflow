import { describe, expect, it } from "vitest";
import { LIVE_ACTION_CAPABILITY } from "@/lib/domain/live-capabilities";
import { confirmationFor, keysActive, TRANSITIONS } from "./live-transitions";

describe("the transition policy", () => {
  it("every transition sends a real server action, with the SAME capability the server demands", () => {
    for (const t of Object.values(TRANSITIONS)) expect(LIVE_ACTION_CAPABILITY[t.action], t.id).toBe(t.capability);
  });
  it("the routine path never opens a dialog: Go, Previous, Hold and Resume are routine and need nothing extra", () => {
    for (const id of ["go", "previous", "hold", "resume"] as const) {
      expect(TRANSITIONS[id].routine).toBe(true);
      expect(confirmationFor(id)).toBe("none");
    }
  });
  it("everything that is not routine asks for something: a confirmation, a reason, or both", () => {
    for (const t of Object.values(TRANSITIONS).filter((x) => !x.routine)) expect(t.confirmation, t.id).not.toBe("none");
  });
  it("Skip and Cut need a reason (the server refuses without one); Cut also confirms because it changes the plan", () => {
    expect(TRANSITIONS.skip.confirmation).toBe("reason");
    expect(TRANSITIONS.cut.confirmation).toBe("confirm+reason");
  });
  it("a one-cue Jump is not a special event; a bigger one is", () => {
    expect(confirmationFor("jump", { jumpDistance: 1 })).toBe("none");
    expect(confirmationFor("jump", { jumpDistance: 4 })).toBe("confirm");
  });
  it("only routine transitions have a key, and navigation and execution are labelled apart", () => {
    for (const t of Object.values(TRANSITIONS)) if (t.keyboard) expect(t.routine, t.id).toBe(true);
    expect(TRANSITIONS.previous.kind).toBe("navigation");
    expect(TRANSITIONS.jump.kind).toBe("navigation");
    expect(TRANSITIONS.go.kind).toBe("execution");
  });
});

describe("arming", () => {
  const ok = { armed: true, holdsControl: true, canCall: true, dialogOpen: false, windowFocused: true, live: true };
  it("keys work only when every condition holds", () => {
    expect(keysActive(ok)).toBe(true);
    for (const k of ["armed", "holdsControl", "canCall", "windowFocused", "live"] as const) expect(keysActive({ ...ok, [k]: false }), k).toBe(false);
    expect(keysActive({ ...ok, dialogOpen: true })).toBe(false);
  });
});
