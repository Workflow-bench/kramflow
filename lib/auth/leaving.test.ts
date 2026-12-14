import { describe, expect, it, vi } from "vitest";

// Settings 10 R1 M4. Found with a real browser: after a confirmed sign-out the editors' risk drops to none and the history owner stepped back over its extra entry, cancelling the navigation to the start page (ERR_ABORTED).
// The flag is process-wide and permanent, so each case loads fresh modules.
describe("leaving flag and the editor history owner", () => {
  it("normally a closing editor steps back over its own entry; while the app is leaving it does not (that step would cancel the navigation)", async () => {
    for (const leaving of [false, true]) {
      vi.resetModules();
      const { EditorHistoryOwner, EDITOR_STATE_KEY } = await import("@/lib/editor-history-owner");
      if (leaving) (await import("@/lib/auth/leaving")).markLeaving();
      let state: unknown = { next: "x" }; let backs = 0;
      const win = { history: { get state() { return state; }, pushState(d: unknown) { state = d; }, back() { backs++; }, forward() {} }, location: { href: "http://x/e/ev/settings" }, addEventListener() {}, removeEventListener() {} };
      const owner = new EditorHistoryOwner(win, { isProtected: () => true, onBackClose() {}, onBackProtected() {} });
      owner.open("settings-event-details");
      expect(!!(state as Record<string, unknown>)[EDITOR_STATE_KEY]).toBe(true);
      owner.close();
      expect(backs).toBe(leaving ? 0 : 1);
    }
  });
  it("the flag starts unset", async () => {
    vi.resetModules();
    expect((await import("@/lib/auth/leaving")).isLeaving()).toBe(false);
  });
});
