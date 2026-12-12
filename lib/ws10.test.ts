import { describe, expect, it } from "vitest";
import { effectiveAccess, lossIfRemoved, presetPreview } from "@/lib/domain/effective-access";
import { buildDiagnostics, redactText } from "@/lib/support/diagnostics";
import { executiveOverview } from "@/lib/insight/executive";
import { archiveReview } from "@/lib/plan/archive-review";
import type { Grant } from "@/lib/domain/capabilities";

describe("effective access preview (KF-293)", () => {
  const ev = { kind: "event", id: "e1" } as const;
  it("describes a preset and a limited exception in words", () => {
    expect(presetPreview("viewer", "this event").lines.find((l) => l.capability === "plan.read")).toMatchObject({ allowed: true, words: "See the plan" });
    const lim = presetPreview("editor", "this event", ["plan.read"]);
    expect(lim.allowedCount).toBe(1);
    expect(lim.narrowed).toBe(true);
  });
  it("adds grants up, names the grant each ability comes from, and says what removal would cost", () => {
    const grants: Grant[] = [{ role: "viewer", scope: ev }, { role: "caller", scope: ev, only: ["live.call"] }];
    const a = effectiveAccess(grants);
    expect(a.lines.find((l) => l.capability === "live.call")?.via).toContain("caller");
    expect(lossIfRemoved(grants, 1)).toContain("live.call");
    expect(lossIfRemoved(grants, 0)).not.toContain("live.call");
    expect(effectiveAccess([]).sentence).toBe("No access.");
  });
});
describe("support diagnostics (KF-267/356)", () => {
  it("redacts addresses, phones, tokens and credentialed URLs, and carries no event content", () => {
    expect(redactText("mail ana@x.com or +1 (415) 555-0100 token=abc123 https://u:p@h.io/x eyJhbGciOiJIUzI1NiIsInR5cCI6")).not.toMatch(/ana@|555|abc123|u:p|eyJ/);
    const b = buildDiagnostics({ build: "b1", userAgent: "UA ana@x.com", viewport: { w: 390, h: 844 }, online: false, clockOffsetMs: 120, connection: "offline", eventId: "4b0d2f3e-1111-2222-3333-444455556666", planVersion: 3, route: "/e/4b0d2f3e-1111-2222-3333-444455556666/operator?x=secret", steps: ["Pressed Go on cue 4; call ana@x.com"], recent: [{ at: "t", kind: "go", outcome: "unknown", code: "timeout" }] }, 1_800_000_000_000);
    const text = JSON.stringify(b);
    expect(text).not.toMatch(/ana@|secret|4b0d2f3e/);
    expect(b.reference).toMatch(/^KF-[A-Z0-9]{5}-[A-Z0-9]{5}$/);
    expect(b.redacted).toBe(true);
    expect(b.notIncluded).toContain("Cue names, notes and scripts");
  });
});
describe("executive overview (KF-412)", () => {
  it("shows accountable owners, ordered approvals, an honest forecast and never computes money", () => {
    const o = executiveOverview({ criticalNotReady: [{ title: "Mic", owner: null, cause: "unconfirmed" }], approvals: [{ id: "a", title: "A", requestedBy: null, waitingMinutes: 5 }, { id: "b", title: "B", requestedBy: null, waitingMinutes: 50 }], openIncidents: [{ id: "i", severity: "major", summary: "Power", owner: "Bo" }, { id: "j", severity: "note", summary: "x", owner: null }], forecast: { plannedEnd: "22:00", predictedEnd: null, basis: "plan-only" }, financeLink: null });
    expect(o.risks.map((r) => r.owner)).toEqual(["Bo", "nobody named"]);
    expect(o.approvals[0].id).toBe("b");
    expect(o.forecast.credible).toBe(false);
    expect(o.finance).toContain("does not hold budget");
  });
});
describe("archive review (KF-414)", () => {
  it("lists open exceptions, incidents, gear, handoffs and unowned follow-up", () => {
    const r = archiveReview([{ id: "e", kind: "exception", state: "open", data: { summary: "Late truck" } }, { id: "i", kind: "incident", state: "open", data: { summary: "Fall" } }, { id: "d", kind: "exception", state: "closed", data: { summary: "done" } }], { unreturnedGear: ["Mic 4"], unackedHandoffs: ["Stage left"], hoursOwner: "Ana", exportOwner: null });
    expect(r.items.map((x) => x.kind)).toEqual(["exception", "incident", "gear", "handoff", "export"]);
    expect(r.ready).toBe(false);
    expect(archiveReview([], { hoursOwner: "a", exportOwner: "b" }).ready).toBe(true);
  });
});
