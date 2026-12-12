import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Codex R3 source guard. The measured proof (actual innerWidth/innerHeight at
// 320x568, 390x844, 1024x600, 614x360 and 200% zoom) is browser evidence in the
// handoff; this only stops the bounding from being silently removed.
const src = readFileSync(path.resolve(__dirname, "confirm-dialog.tsx"), "utf8");

describe("ConfirmDialog height containment (source guard)", () => {
  // R1 M1 (Codex review 04-12): the title is no longer a separate fixed box. A long title at enlarged text was clipped into its own scroller that
  // the keyboard could not reach, so the title now scrolls WITH the description and body in one region that joins the Tab cycle when it
  // overflows. Still guarded here: the dialog is bounded, the actions stay outside the scroller, and the title is never its own clipped box.
  it("bounds the dialog to the dynamic viewport, keeps the actions outside the scroller, and never clips the title in a box of its own", () => {
    expect(src).toMatch(/max-h-\[calc\(100dvh-2rem\)\]/);
    expect(src).toMatch(/flex-col/);
    expect(src).not.toMatch(/<h2[^>]*(overflow-y-auto|max-h-)/);
    expect(src.indexOf("<h2")).toBeGreaterThan(src.indexOf("data-confirm-body"));
    expect(src).toMatch(/tabIndex=\{regionScrolls \? 0 : undefined\}/);
    expect(src).toMatch(/data-confirm-body[^>]*overflow-y-auto/);
    expect(src).toMatch(/flex shrink-0 flex-wrap items-center gap-3 mt-6/);
  });
  it("keeps the action buttons outside the scrolling region", () => {
    const body = src.indexOf("data-confirm-body");
    const actions = src.indexOf("flex shrink-0 flex-wrap items-center gap-3 mt-6");
    const closeBody = src.lastIndexOf("</div>", actions);
    expect(closeBody).toBeGreaterThan(body);
    expect(actions).toBeGreaterThan(closeBody);
  });
  it("still opens destructive confirmations on Cancel and traps focus through useDialogFocus", () => {
    expect(src).toMatch(/data-initial-focus=\{tone !== "default" \? "" : undefined\}/);
    expect(src).toMatch(/useDialogFocus\(open, dialogRef\)/);
  });
});
