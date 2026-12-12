import { describe, expect, it } from "vitest";
import { applyFilters } from "@/lib/cue-filters";
import { blastRadius } from "@/lib/insight/blast-radius";
import { buildDiagnostics } from "@/lib/support/diagnostics";
import type { Session } from "@/lib/types";

// KF-265: representative size measurements of the PURE plan logic at 100 / 300 / 1000 rows. This records what happens; it does NOT set or enforce a budget (none has been agreed).
// Numbers are machine-dependent wall-clock medians over a few runs and are printed, not asserted. Rendering, network, database, simultaneous editors/viewers, paste and print are
// NOT measured here: they need the mounted browser suite and a real server (see docs/p2/MEASUREMENTS.md).
const SIZES = [100, 300, 1000];
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, duration: i % 7 === 0 ? 0 : 5, presenter: i % 5 === 0 ? null : `P${i}`, status: i % 3 === 0 ? "pending" : "confirmed", title: "x".repeat(i % 50 === 0 ? 2000 : 30) }));
const median = (f: () => void, runs = 7) => { const t: number[] = []; for (let r = 0; r < runs; r++) { const s = performance.now(); f(); t.push(performance.now() - s); } return t.sort((a, b) => a - b)[Math.floor(runs / 2)]; };
describe("pure plan logic at size (recorded, not budgeted)", () => {
  it("measures filter, blast-radius and diagnostics at 100/300/1000 rows", () => {
    const out: string[] = [];
    for (const n of SIZES) {
      const rs = rows(n);
      const f = median(() => applyFilters(rs, ["noDuration", "noPresenter", "notConfirmed", "locked"], { lockedIds: new Set(rs.slice(0, 20).map((r) => r.id)) }));
      const sessions = [{ id: "s", items: rs.map((r, i) => ({ id: r.id, order: i, status: "confirmed", timeIsComputed: i % 2 === 0 })) }] as unknown as Session[];
      const b = median(() => blastRadius({ cueIds: ["c0"], sessions, impact: { departments: [], people: [] }, requirements: [], acknowledgedNow: null, readinessKnown: false }));
      const d = median(() => buildDiagnostics({ build: "b", userAgent: "ua", viewport: null, online: true, clockOffsetMs: 0, connection: "connected", recent: Array.from({ length: 200 }, () => ({ at: "t", kind: "go", outcome: "confirmed" as const })), eventId: null, planVersion: 1, route: "/e/x", steps: [] }, 0));
      out.push(`${n} rows: filter ${f.toFixed(2)} ms, blast-radius ${b.toFixed(2)} ms, diagnostics ${d.toFixed(2)} ms`);
      expect(applyFilters(rs, [], { lockedIds: new Set() }).kept).toHaveLength(n);
    }
    console.info(`[KF-265 measurements, ${process.version}, ${process.platform}/${process.arch}]\n${out.join("\n")}`);
  });
});

// KF-265: the import path at size: building a workbook, parsing it and validating every row, at 100/300/1000 rows, with long text. Recorded, not budgeted.
import * as XLSX2 from "xlsx";
import { parseCueSheet as parse2 } from "@/lib/parse-cuesheet";
describe("import parse at size (recorded, not budgeted)", () => {
  it("measures workbook parse at 100/300/1000 rows with long text", () => {
    const out: string[] = [];
    for (const n of [100, 300, 1000]) {
      const HEAD = ["#", "Start Time", "End Time", "Duration (Min)", "Item", "Description", "Presenter", "Presenter Requirement", "Presenter Contact", "Mics (wireless/ stage/podium)", "Audio", "Sidescreens", "Backdrop", "Side", "Hall Lights", "Stage/Speaker Lights", "Camera Angle", "Props", "Curtains", "Notes"];
      const aoa: unknown[][] = [["Event | Day 1 | Morning"], [], HEAD, ...Array.from({ length: n }, (_, i) => [i + 1, 0.75 + i / 5000, 0.76 + i / 5000, 5 / 1440, `ITEM${i}`, `x | Item ${i} ${"long title ".repeat(i % 9)}${i % 29 === 0 ? "u".repeat(120) : ""}`, i % 3 === 0 ? "Alex with a rather long presenter name" : "Sam", "", "", "", "", "", "", "", "", "", "", "", "", ""])];
      const wb = XLSX2.utils.book_new();
      XLSX2.utils.book_append_sheet(wb, XLSX2.utils.aoa_to_sheet(aoa), "Sheet1");
      const buf = Buffer.from(XLSX2.write(wb, { type: "buffer", bookType: "xlsx" }));
      const t: number[] = [];
      let parsed: ReturnType<typeof parse2> | null = null;
      for (let r = 0; r < 5; r++) { const s = performance.now(); parsed = parse2(buf); t.push(performance.now() - s); }
      t.sort((a, b) => a - b);
      expect(parsed!.programs).toHaveLength(n);
      out.push(`${n} rows: parse ${t[2].toFixed(1)} ms (file ${(buf.length / 1024).toFixed(0)} KiB)`);
    }
    console.info(`[KF-265 import measurements, ${process.version}, ${process.platform}/${process.arch}]\n${out.join("\n")}`);
  });
});
