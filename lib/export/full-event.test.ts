import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildFullEvent, FULL_EXPORT_KEYS, FULL_EXPORT_SCHEMA, type FullInput } from "./full-event";
import type { Program, Session } from "@/lib/types";

const prog = (id: string, o: Partial<Program> = {}): Program => ({ id, order: 1, type: "item", title: "Welcome", kicker: null, itemCode: null, presenter: "Ada", presenterRequirement: null, presenterContact: "+1 555 0100", sectionLabel: null, partitionId: null, scheduledStart: "9:00 AM", scheduledEnd: "9:30 AM", timeIsComputed: true, durationMinutes: 30, audio: { mic: true, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const session: Session = { id: "s1", sheetName: "s", eventName: "E", dayLabel: "D1", sessionLabel: "AM", partitions: [], items: [prog("c1")] };
const base: FullInput = { event: { id: "11111111-aaaa-4aaa-8aaa-111111111111", name: "Summit", venue: "Hall A", timezone: "Europe/London", eventDate: "2026-11-01" }, sessions: [session], issues: [{ versionNumber: 1, label: "First", note: null, contentHash: "h", cueCount: 1, issuedByName: "Sam", issuedAt: "2026-10-30T10:00:00Z" }], actuals: { c1: { actualStart: "2026-11-01T09:01:00Z", actualEnd: null } }, requirements: [], assignments: [], people: [{ id: "p1", name: "Ada", department: "Talent" }], media: [], actor: { name: "Ed", role: "editor" }, generatedAt: "2026-11-02T08:00:00Z", basis: { status: "none" } };
const build = (o: Partial<FullInput> = {}) => { const r = buildFullEvent({ ...base, ...o }); if ("error" in r) throw new Error(r.error); return r; };

describe("full-event export (KF-089)", () => {
  it("has exactly the documented top-level keys, in order, and the schema id", () => {
    const d = build().document;
    expect(Object.keys(d)).toEqual([...FULL_EXPORT_KEYS]);
    expect(d.schema).toBe(FULL_EXPORT_SCHEMA);
  });
  it("the schema document describes every top-level key", () => {
    const doc = readFileSync(join(process.cwd(), "docs/export/EVENT-EXPORT-SCHEMA.md"), "utf8");
    for (const k of FULL_EXPORT_KEYS) expect(doc, k).toContain(`\`${k}\``);
    expect(doc).toContain(FULL_EXPORT_SCHEMA);
  });
  it("never contains a presenter contact, whatever the role", () => {
    for (const role of ["viewer", "editor", "owner"] as const) expect(build({ actor: { name: "x", role } }).body).not.toContain("555 0100");
  });
  it("actuals need editor access and are null (not empty) for a viewer, with the reason listed", () => {
    const v = build({ actor: { name: "v", role: "viewer" } }).document;
    expect(v.actuals).toBeNull();
    expect(JSON.stringify(v.omitted)).toContain("Actual times need editor access");
    expect((build().document.actuals as Record<string, unknown>).c1).toBeTruthy();
  });
  it("sections that could not be read are null and listed as omitted, never silently empty", () => {
    const d = build({ issues: null, requirements: null, assignments: null, people: null, media: null }).document;
    expect(d.issuedVersions).toBeNull();
    expect(d.requirements).toBeNull();
    expect(JSON.stringify(d.omitted)).toContain("Issued versions aren't readable");
  });
  it("the fingerprint ignores the clock and the maker, so an unchanged event gives the same value", () => {
    const a = build().document.fingerprint;
    const b = build({ generatedAt: "2027-01-01T00:00:00Z", actor: { name: "Someone else", role: "owner" } }).document.fingerprint;
    expect(a).toBe(b);
    expect(build({ sessions: [{ ...session, items: [prog("c1", { title: "Changed" })] }] }).document.fingerprint).not.toBe(a);
  });
});
