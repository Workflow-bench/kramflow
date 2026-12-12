import { describe, expect, it } from "vitest";
import { discardText, uncertainCode } from "@/components/readiness/use-form-draft";

// The discard question may describe what is known; it must never promise that Discard cancels, undoes or settles a save.
describe("discard question wording", () => {
  const states = { unsent: discardText(false, false), sending: discardText(true, false), unknown: discardText(false, true), both: discardText(true, true) };
  it("says 'not saved' only when no save is sent or unanswered", () => {
    expect(states.unsent).toMatch(/have not been saved/);
    for (const k of ["sending", "unknown", "both"] as const) expect(states[k], k).not.toMatch(/not been (sent|saved)|nothing has been sent/i);
  });
  it("sending and unknown say the save may still go through or may already be saved, and that Discard changes neither", () => {
    expect(states.sending).toMatch(/being sent/);
    expect(states.sending).toMatch(/does not stop that save/);
    expect(states.unknown).toMatch(/may or may not have been saved/);
    expect(states.unknown).toMatch(/does not cancel or undo/);
  });
  it("never claims a cancel, undo, rollback or safe replay", () => {
    for (const [k, t] of Object.entries(states)) expect(t, k).not.toMatch(/(has|was|been) (cancelled|canceled|undone|rolled back)|safe to (resend|try again)|will be (cancelled|undone)/i);
  });
  it("only a lost, late or blocked answer counts as unclear; a clear refusal does not", () => {
    const mk = (code: string | null) => ({ ok: false as const, status: 0, code, error: "x", body: {} });
    expect(uncertainCode(mk("unknown"))).toBe(true);
    expect(uncertainCode(mk("blocked"))).toBe(true);
    expect(uncertainCode(mk("stale"))).toBe(false);
    expect(uncertainCode(mk(null))).toBe(false);
    expect(uncertainCode({ ok: true, body: {} })).toBe(false);
  });
});
