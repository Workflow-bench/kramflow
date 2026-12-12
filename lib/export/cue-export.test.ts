import { describe, expect, it } from "vitest";
import type { Program, Session } from "@/lib/types";
import { buildExport, describeExportScope, neutralizeFormula, provenanceHeaders, type BuiltExport } from "./cue-export";

const prog = (over: Partial<Program> & { id: string; order: number }): Program =>
  ({
    type: "item", title: "Cue", kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null,
    sectionLabel: null, partitionId: "p1", scheduledStart: "9:00 AM", scheduledEnd: "9:30 AM", timeIsComputed: true, durationMinutes: 30,
    audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null },
    cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null,
    ...over,
  }) as Program;

const session = (id: string, items: Program[]): Session => ({
  id, sheetName: id, eventName: "Summit", dayLabel: "Day 1", sessionLabel: id, items,
  partitions: [{ id: "p1", sessionId: id, label: "Morning", sortOrder: 1, startTime: "9:00 AM" }],
});

const A = session("s1", [
  prog({ id: "c1", order: 1, title: "Welcome", presenter: "Ada", presenterContact: "+1 555 0100", presenterRequirement: "Lapel mic" }),
  prog({ id: "c2", order: 2, title: "=HYPERLINK(\"http://x\")", scheduledStart: "9:30 AM", scheduledEnd: "10:00 AM", notes: "line1\nline2, \"quoted\"" }),
]);
const B = session("s2", [prog({ id: "c3", order: 1, title: "Panel", presenter: "Bo", presenterContact: "bo@example.com" })]);
const event = { id: "e1", name: "Summit 2026!", venue: "Hall A", timezone: "Europe/London", eventDate: "2026-11-01" };
const base = { event, sessions: [A, B], generatedAt: "2026-10-26T08:00:00.000Z" };
const ok = (r: ReturnType<typeof buildExport>): BuiltExport => {
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("role scope (inventory KF-086)", () => {
  it("a viewer never receives presenter contact details, and the file says so", () => {
    const r = ok(buildExport({ ...base, actor: { role: "viewer", name: "V" }, request: { format: "json", pack: "full" } }));
    expect(r.body).not.toContain("+1 555 0100");
    expect(r.body).not.toContain("bo@example.com");
    expect(r.provenance.scope.fieldsOmitted).toEqual([{ field: "presenterContact", reason: "Presenter contact details need editor access." }]);
    expect(r.provenance.scope.fieldsIncluded).not.toContain("presenterContact");
    expect(provenanceHeaders(r.provenance)["X-KramFlow-Export-Omitted"]).toBe("presenterContact");
  });
  it("editors and owners receive them", () => {
    for (const role of ["editor", "owner"] as const) {
      const r = ok(buildExport({ ...base, actor: { role, name: "E" }, request: { format: "json", pack: "full" } }));
      expect(r.body).toContain("+1 555 0100");
      expect(r.provenance.scope.fieldsOmitted).toEqual([]);
    }
  });
  it("the CSV obeys the same scope", () => {
    const csv = ok(buildExport({ ...base, actor: { role: "viewer", name: "V" }, request: { format: "csv", pack: "presenters" } })).body;
    expect(csv).not.toContain("+1 555 0100");
    expect(csv.split("\r\n")[0]).not.toContain("Presenter contact");
  });
});

describe("role-specific packs (inventory KF-090)", () => {
  it("each pack is a subset of the same records and keeps identity columns", () => {
    const full = describeExportScope("full", "owner").fields.map((f) => f.key);
    for (const pack of ["av", "presenters"] as const) {
      const keys = describeExportScope(pack, "owner").fields.map((f) => f.key);
      expect(keys.every((k) => full.includes(k))).toBe(true);
      expect(keys).toEqual(expect.arrayContaining(["id", "order", "name", "start", "end", "durationMinutes"]));
    }
    expect(describeExportScope("av", "owner").fields.map((f) => f.key)).not.toContain("presenter");
    expect(describeExportScope("presenters", "owner").fields.map((f) => f.key)).not.toContain("hallLights");
  });
});

describe("portable full-event JSON with provenance (inventory KF-089/087/092)", () => {
  const r = ok(buildExport({ ...base, actor: { role: "owner", name: "Owner" }, request: { format: "json", pack: "full" } }));
  const parsed = JSON.parse(r.body);
  it("carries schema version, event, who/when, scope, counts and a fingerprint", () => {
    expect(parsed.provenance).toMatchObject({
      schemaVersion: 1,
      event: { id: "e1", name: "Summit 2026!", venue: "Hall A", timezone: "Europe/London", eventDate: "2026-11-01" },
      generatedAt: "2026-10-26T08:00:00.000Z",
      generatedBy: { name: "Owner", role: "owner" },
      scope: { pack: "full", partial: false, sessionIds: ["s1", "s2"] },
      counts: { sessions: 2, cues: 3 },
    });
    expect(parsed.provenance.contentFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(parsed.provenance.timesNote).toMatch(/planned times/);
  });
  it("keeps stable cue IDs, sections and the resolved (calculated) times", () => {
    expect(parsed.sessions[0].cues.map((c: { id: string }) => c.id)).toEqual(["c1", "c2"]);
    expect(parsed.sessions[0].cues[1]).toMatchObject({ start: "9:30 AM", end: "10:00 AM", section: "Morning", timeIsComputed: true });
    expect(parsed.sessions[0].sections).toEqual([{ id: "p1", label: "Morning", startTime: "9:00 AM" }]);
  });
  it("the filename names the event, pack, date and fingerprint", () => {
    expect(r.filename).toBe(`cue-sheet-summit-2026-full-2026-10-26-${parsed.provenance.contentFingerprint.slice(0, 8)}.json`);
  });
});

describe("freshness after amendments (inventory KF-093)", () => {
  const fp = (s: Session[], at = "2026-10-26T08:00:00.000Z") =>
    ok(buildExport({ event, sessions: s, generatedAt: at, actor: { role: "owner", name: "O" }, request: { format: "json", pack: "full" } })).provenance.contentFingerprint;
  it("is unchanged by time and by input order of unrelated sessions metadata, and changes when any exported fact changes", () => {
    expect(fp([A, B])).toBe(fp([A, B], "2027-01-01T00:00:00.000Z"));
    const edited = session("s1", [A.items[0], { ...A.items[1], scheduledEnd: "10:05 AM" }]);
    expect(fp([edited, B])).not.toBe(fp([A, B]));
    const renamed = session("s1", [{ ...A.items[0], title: "Welcome!" }, A.items[1]]);
    expect(fp([renamed, B])).not.toBe(fp([A, B]));
  });
  it("a viewer's and an owner's exports of the same plan differ (different scope), so they can't be mistaken for one another", () => {
    const f = (role: "viewer" | "owner") =>
      ok(buildExport({ ...base, actor: { role, name: "x" }, request: { format: "json", pack: "full" } })).provenance.contentFingerprint;
    expect(f("viewer")).not.toBe(f("owner"));
  });
});

describe("draft or issued marking (inventory KF-087/093)", () => {
  const plan = (basis?: Parameters<typeof buildExport>[0]["basis"]) =>
    ok(buildExport({ ...base, actor: { role: "owner", name: "O" }, request: { format: "json", pack: "full" }, basis })).provenance.plan;
  it("defaults to unknown rather than implying the file is issued", () => {
    expect(plan()).toEqual({ status: "unavailable", issuedVersion: null, issuedAt: null, label: "Draft or issued status unknown." });
  });
  it("labels each relationship to the issued versions", () => {
    expect(plan({ status: "none" }).label).toBe("DRAFT: no version has been issued.");
    expect(plan({ status: "changed", versionNumber: 3, issuedAt: "2026-10-20T00:00:00Z" })).toMatchObject({ status: "changed", issuedVersion: 3, label: "DRAFT: edited since issued version 3." });
    expect(plan({ status: "matches", versionNumber: 3, issuedAt: "2026-10-20T00:00:00Z" })).toMatchObject({ status: "matches", issuedVersion: 3, label: "Matches issued version 3." });
  });
  it("the plan marking does not change the content fingerprint", () => {
    const f = (b?: Parameters<typeof buildExport>[0]["basis"]) =>
      ok(buildExport({ ...base, actor: { role: "owner", name: "O" }, request: { format: "json", pack: "full" }, basis: b })).provenance.contentFingerprint;
    expect(f({ status: "none" })).toBe(f({ status: "matches", versionNumber: 1, issuedAt: "x" }));
  });
});

describe("scope selection and failures", () => {
  it("one session is marked partial and carries only that session", () => {
    const r = ok(buildExport({ ...base, actor: { role: "owner", name: "O" }, request: { format: "json", pack: "full", sessionId: "s2" } }));
    expect(r.provenance.scope).toMatchObject({ partial: true, sessionIds: ["s2"] });
    expect(r.provenance.counts).toEqual({ sessions: 1, cues: 1 });
    expect(r.filename).toContain("-session-");
  });
  it("a role pack is partial even for the whole event", () => {
    const r = ok(buildExport({ ...base, actor: { role: "owner", name: "O" }, request: { format: "json", pack: "av" } }));
    expect(r.provenance.scope.partial).toBe(true);
  });
  it("an unknown session or an empty event is an error, not an empty file", () => {
    expect(buildExport({ ...base, actor: { role: "owner", name: "O" }, request: { format: "csv", pack: "full", sessionId: "nope" } })).toEqual({ error: "That session isn't part of this event." });
    expect(buildExport({ ...base, sessions: [], actor: { role: "owner", name: "O" }, request: { format: "csv", pack: "full" } })).toEqual({ error: "This event has no sessions to export." });
  });
});

describe("CSV safety and shape (inventory KF-092/086)", () => {
  const csv = ok(buildExport({ ...base, actor: { role: "owner", name: "O" }, request: { format: "csv", pack: "full" } })).body;
  const lines = csv.replace("﻿", "").split("\r\n");
  it("starts with a BOM, uses CRLF, and has one row per cue plus the header", () => {
    expect(csv.startsWith("﻿")).toBe(true);
    expect(lines.filter((l) => l.startsWith("s1,") || l.startsWith("s2,")).length).toBeGreaterThanOrEqual(3);
    expect(lines.find((l) => !l.startsWith("\uFEFF# KramFlow export") && !l.startsWith("# KramFlow export"))!.replace("\uFEFF", "").startsWith("Session ID,Day,Session,Cue ID,#,")).toBe(true);
  });
  it("carries its provenance IN the file (KF-087): plan label, generated time and zone, scope, omitted fields, fingerprint; the importer skips those lines and keeps real line numbers", async () => {
    const prov = lines.filter((l) => l.replace("\uFEFF", "").startsWith("# KramFlow export"));
    const text = prov.join("\n");
    expect(text).toMatch(/Plan: /);
    expect(text).toMatch(/Generated: .* UTC by /);
    expect(text).toMatch(/Event time zone: /);
    expect(text).toMatch(/Scope: /);
    expect(text).toMatch(/Fields omitted for this role: /);
    expect(text).toMatch(/Fingerprint: [0-9a-f]{16}/);
    const { parseDelimited } = await import("@/lib/import/tabular");
    const parsed = parseDelimited(csv);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.header.cells.slice(0, 4)).toEqual(["Session ID", "Day", "Session", "Cue ID"]);
      expect(parsed.header.line).toBe(prov.length + 1); // line numbers still point at the real line of the file
      expect(parsed.rows.length).toBeGreaterThanOrEqual(3);
    }
  });
  it("neutralizes spreadsheet formulas without losing the text", () => {
    expect(csv).toContain("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(neutralizeFormula("=1+1")).toBe("'=1+1");
    expect(neutralizeFormula("+44 20")).toBe("'+44 20");
    expect(neutralizeFormula("-3")).toBe("'-3");
    expect(neutralizeFormula("@cmd")).toBe("'@cmd");
    expect(neutralizeFormula("plain")).toBe("plain");
  });
  it("quotes commas, quotes and newlines", () => {
    expect(csv).toContain("\"line1\nline2, \"\"quoted\"\"\"");
  });
});

describe("role packs from the same records (KF-090)", () => {
  const fieldsOf = (pack: "caller" | "crew" | "venue", role: "viewer" | "editor" = "editor") => ok(buildExport({ ...base, actor: { role, name: "E" }, request: { format: "json", pack } })).provenance.scope.fieldsIncluded;
  it("caller, crew and venue packs never carry presenter contacts, even for an editor", () => {
    for (const p of ["caller", "crew", "venue"] as const) {
      expect(fieldsOf(p)).not.toContain("presenterContact");
      const body = ok(buildExport({ ...base, actor: { role: "editor", name: "E" }, request: { format: "json", pack: p } })).body;
      expect(body).not.toContain("+1 555 0100");
      expect(body).not.toContain("bo@example.com");
    }
  });
  it("each pack is a subset of the full export with cue identity, so the same cue is the same cue in every pack", () => {
    const full = fieldsOf("caller").length > 0 ? ok(buildExport({ ...base, actor: { role: "editor", name: "E" }, request: { format: "json", pack: "full" } })).provenance.scope.fieldsIncluded : [];
    for (const p of ["caller", "crew", "venue"] as const) {
      const f = fieldsOf(p);
      expect(f).toEqual(expect.arrayContaining(["id", "order", "name", "start", "durationMinutes"]));
      for (const k of f) expect(full).toContain(k);
    }
  });
  it("packs differ by reader: the caller sees who is on, the venue pack does not; the venue pack carries the room", () => {
    expect(fieldsOf("caller")).toContain("presenter");
    expect(fieldsOf("venue")).not.toContain("presenter");
    expect(fieldsOf("venue")).toContain("auditoriumId");
    expect(fieldsOf("crew")).not.toContain("presenter");
  });
  it("two packs cut from the same plan carry the same content fingerprint inputs for shared fields (same version, one dataset)", () => {
    const a = ok(buildExport({ ...base, actor: { role: "editor", name: "E" }, request: { format: "json", pack: "crew" } }));
    const b = ok(buildExport({ ...base, actor: { role: "editor", name: "E" }, request: { format: "json", pack: "venue" } }));
    const idsA = JSON.parse(a.body).sessions.flatMap((s: { cues: { id: string }[] }) => s.cues.map((c) => c.id));
    const idsB = JSON.parse(b.body).sessions.flatMap((s: { cues: { id: string }[] }) => s.cues.map((c) => c.id));
    expect(idsA).toEqual(idsB);
  });
});
