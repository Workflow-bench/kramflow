import { describe, expect, it } from "vitest";
import { isUuid, lineageFor, newRecordId } from "./ids";
import { canTransitionRun, checkEventContext, deriveDimensions, describeBasis, isValidTimezone, publicationState, showLifecycle } from "./model";

describe("identity contract", () => {
  it("ids are UUIDs chosen once; a duplicate gets a NEW id with lineage to its source and can never reuse it", () => {
    const src = newRecordId();
    expect(isUuid(src)).toBe(true);
    const l = lineageFor("cue", src);
    expect(l.sourceId).toBe(src);
    expect(l.id).not.toBe(src);
    expect(isUuid(l.id)).toBe(true);
    expect(() => lineageFor("cue", src, src)).toThrow(/own new id/);
    expect(() => lineageFor("cue", src, src.toUpperCase())).toThrow(/own new id/);
    expect(() => lineageFor("cue", "row-3")).toThrow(/source/);
    expect(() => lineageFor("cue", src, "not-a-uuid")).toThrow(/own new id/);
  });
});

describe("event context (short creation contract)", () => {
  const ok = { name: "  Annual   Gala ", venue: "", eventDate: "2026-11-01", timezone: "Asia/Kolkata", timeFormat: "24h" };
  it("normalises the name, takes the zone and the 12/24-hour choice", () => {
    expect(checkEventContext(ok)).toEqual({ ok: true, value: { name: "Annual Gala", venue: null, eventDate: "2026-11-01", timezone: "Asia/Kolkata", timeFormat: "24h" } });
    expect(checkEventContext({ ...ok, timeFormat: undefined })).toMatchObject({ ok: true, value: { timeFormat: "12h" } }); // compatible default
  });
  it("refuses a missing/unknown zone, a bad date (incl. impossible days) and an unknown format, with a message per field", () => {
    const r = checkEventContext({ name: "", timezone: "Mars/Olympus", eventDate: "2026-02-30", timeFormat: "36h" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["eventDate", "name", "timeFormat", "timezone"]);
    expect(checkEventContext({ ...ok, timezone: "" })).toMatchObject({ ok: false, errors: { timezone: expect.stringContaining("Choose") } });
    expect(isValidTimezone("UTC")).toBe(true);
    expect(isValidTimezone("Europe/Not_A_City")).toBe(false);
  });
});

describe("independent state dimensions", () => {
  const facts = { archivedAt: null, cancelledAt: null };
  it("each dimension comes from its own facts: an archived show can still be 'draft-ahead' and have a live position", () => {
    const d = deriveDimensions({ facts: { archivedAt: "t", cancelledAt: null }, latestIssueHash: "a", draftHash: "b", hasDisplayLinks: true, livePosition: "on-hold", custody: "other" });
    expect(d).toEqual({ lifecycle: "archived", publication: "draft-ahead", visibility: ["members", "display-links"], readiness: "not-assessed", livePosition: "on-hold", custody: "other" });
  });
  it("publication is never-issued, current or draft-ahead", () => {
    expect(publicationState(null, "x")).toBe("never-issued");
    expect(publicationState("x", "x")).toBe("current");
    expect(publicationState("x", "y")).toBe("draft-ahead");
  });
  it("cancelled and archived are record facts; archived wins", () => {
    expect(showLifecycle(facts)).toBe("active");
    expect(showLifecycle({ archivedAt: null, cancelledAt: "t" })).toBe("cancelled");
    expect(showLifecycle({ archivedAt: "t", cancelledAt: "t" })).toBe("archived");
  });
  it("there is no single aggregated status field", () => {
    expect(Object.keys(deriveDimensions({ facts, latestIssueHash: null, draftHash: "x", hasDisplayLinks: false, livePosition: "not-started", custody: "none" }))).not.toContain("status");
  });
});

describe("runs", () => {
  it("only legal transitions; ended and aborted are final", () => {
    expect(canTransitionRun("planned", "running")).toBe(true);
    expect(canTransitionRun("running", "ended")).toBe(true);
    expect(canTransitionRun("ended", "running")).toBe(false);
    expect(canTransitionRun("aborted", "running")).toBe(false);
    expect(canTransitionRun("planned", "ended")).toBe(false);
  });
  it("a draft basis says nothing approved is being followed", () => {
    expect(describeBasis({ kind: "draft", contentHash: "h" })).toBe("An unissued draft");
    expect(describeBasis({ kind: "issue", issueId: "i", versionNumber: 4, contentHash: "h" })).toBe("Issued version 4");
  });
});

import { readinessDimension } from "./model";
describe("readiness is a dimension of its own (Batch 3)", () => {
  it("never says covered without a recorded critical need, and blocked wins over everything", () => {
    expect(readinessDimension(null)).toBe("not-assessed");
    expect(readinessDimension({ recorded: 0, critical: { total: 0, blocking: 0 } })).toBe("none-recorded");
    expect(readinessDimension({ recorded: 4, critical: { total: 0, blocking: 0 } })).toBe("none-recorded");
    expect(readinessDimension({ recorded: 4, critical: { total: 2, blocking: 1 } })).toBe("blocked");
    expect(readinessDimension({ recorded: 4, critical: { total: 2, blocking: 0 } })).toBe("covered");
  });
});
