import { describe, expect, it } from "vitest";
import { saveStateOf, saveStatusText, type SaveFacts } from "./save-status";

const base: SaveFacts = { saving: false, outcomeUnknown: false, conflict: false, failed: false, dirty: false, savedAt: null };
describe("save status vocabulary (KF-050)", () => {
  it("derives each of the six states", () => {
    expect(saveStateOf({ ...base, outcomeUnknown: true })).toBe("unknown");
    expect(saveStateOf({ ...base, conflict: true })).toBe("conflict");
    expect(saveStateOf({ ...base, failed: true })).toBe("failed");
    expect(saveStateOf({ ...base, saving: true })).toBe("saving");
    expect(saveStateOf({ ...base, dirty: true })).toBe("unsaved");
    expect(saveStateOf(base)).toBe("saved");
  });
  it("never shows an unresolved outcome as saved, unsaved or saving", () => {
    expect(saveStateOf({ ...base, outcomeUnknown: true, dirty: true, saving: true, savedAt: 1 })).toBe("unknown");
  });
  it("a refusal or conflict wins over dirty, since the draft is kept and nothing was saved", () => {
    expect(saveStateOf({ ...base, failed: true, dirty: true })).toBe("failed");
    expect(saveStateOf({ ...base, conflict: true, failed: true, dirty: true })).toBe("conflict");
  });
  it("says when the server confirmed, in the event's time zone", () => {
    const t = Date.UTC(2026, 10, 1, 9, 5);
    expect(saveStatusText("saved", t, "UTC")).toBe("Saved at 09:05");
    expect(saveStatusText("saved", t, "Asia/Kolkata")).toBe("Saved at 14:35");
    expect(saveStatusText("saved", null)).toBe("No changes");
  });
  it("uses fixed words for the others", () => {
    expect(saveStatusText("unknown", null)).toMatch(/may or may not/);
    expect(saveStatusText("failed", null)).toMatch(/still here/);
    expect(saveStatusText("unsaved", null)).toBe("Unsaved changes");
  });
});
