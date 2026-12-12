import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RunBasisView } from "./run-basis-card";

const text = (h: string) => h.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
const counts = { added: 0, removed: 1, moved: 0, changed: 2, consequential: 3, minor: 0 };
const review = (over: object = {}) => ({ identical: false, critical: false, reasons: [], affectedCues: [{ id: "c", name: "Keynote", sessionId: "s", kinds: ["Presenter"], inLiveWindow: true }], roles: ["Presenters"], outputs: ["Green Room"], counts, ...over });
const view = (info: Parameters<typeof RunBasisView>[0]["info"]) => renderToStaticMarkup(createElement(RunBasisView, { info }));

describe("run basis card", () => {
  it("says which plan the run follows; a draft says nothing approved is followed; outputs are declared not pinned", () => {
    const t = text(view({ enabled: true, run: { id: "r", basis: { kind: "draft", contentHash: "h" }, startedAt: null }, drift: { identical: true, review: review({ identical: true }) as never }, outputs: { note: "Screens show the current plan. They are not pinned." } }));
    expect(t).toContain("This run follows: An unissued draft");
    expect(t).toContain("nothing approved is being followed");
    expect(t).toContain("The plan is the same as when this run started.");
    expect(t).toContain("not pinned");
    const issued = text(view({ enabled: true, run: { id: "r", basis: { kind: "issue", issueId: "i", versionNumber: 4, contentHash: "h" }, startedAt: null }, drift: { identical: true, review: review({ identical: true }) as never } }));
    expect(issued).toContain("This run follows: Issued version 4");
  });
  it("drift lists counts, the cues, roles and screens, and flags the live window", () => {
    const html = view({ enabled: true, run: { id: "r", basis: { kind: "issue", issueId: "i", versionNumber: 4, contentHash: "h" }, startedAt: null }, drift: { identical: false, review: review({ critical: true }) as never } });
    const t = text(html);
    expect(t).toContain("The plan has changed since this run started: 0 added, 1 removed, 0 moved, 2 edited");
    expect(t).toContain("Some of it touches the cue on air or the next ones.");
    expect(t).toContain("On air / next: ");
    expect(t).toContain("“Keynote” · Presenter");
    expect(t).toContain("Affects: Presenters. Screens: Green Room.");
    expect(html).toContain("status-orange");
  });
  it("renders nothing when there is no recorded run or the answer is unknown (never a wrong basis)", () => {
    expect(view("unknown")).toBe("");
    expect(view({ enabled: false, run: null })).toBe("");
    expect(view({ enabled: true, run: null })).toBe("");
  });
});
