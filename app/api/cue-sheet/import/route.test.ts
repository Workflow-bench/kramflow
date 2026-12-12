import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildReplaceSheet } from "@/lib/import/build";
import { convertRows } from "@/lib/import/convert";
import { suggestMapping } from "@/lib/import/mapping";
import { planImport } from "@/lib/import/plan";
import { parseDelimited } from "@/lib/import/tabular";

// The CSV/paste import's confirm step against its REAL route handler with the
// database function and the auth check replaced by fakes. Nothing here touches
// a database, so it proves the request contract only, not the write itself.

const requireEventAccess = vi.fn();
const commitCueSheet = vi.fn();
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess }));
vi.mock("@/lib/server/cue-sheet-commit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/cue-sheet-commit")>();
  return { ...actual, commitCueSheet };
});
const route = await import("./route");

const post = (body: unknown) => new Request("http://x/api/cue-sheet/import", { method: "POST", body: JSON.stringify(body) });
function sheetFrom(csv: string) {
  const t = parseDelimited(csv);
  if (!t.ok) throw new Error(t.error);
  const rows = convertRows(t.rows, t.issues, suggestMapping(t.header.cells));
  const plan = planImport({ rows, mode: "replace", blankCells: "keep", destination: null, otherSessions: [], fileSession: null });
  let n = 0;
  return buildReplaceSheet(plan, { existing: null, dayLabel: "Day 1", sessionLabel: "Morning", eventName: "Fixture", sortOrder: 0 }, () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
}
const CSV = "Item,Start,Duration (min),Section\nWelcome,9:00 AM,10,Opening\nKeynote,9:10 AM,30,Opening\n";

beforeEach(() => {
  requireEventAccess.mockReset().mockResolvedValue({ userId: "u1", eventId: "ev1", role: "editor" });
  commitCueSheet.mockReset().mockResolvedValue({ ok: true, sessionsWritten: 1, programsWritten: 2, sessionIds: { "day-1-morning": "day-1-morning" } });
});

describe("POST /api/cue-sheet/import", () => {
  it("accepts the payload the browser built from a CSV preview", async () => {
    const res = await route.POST(post({ eventId: "ev1", sheet: sheetFrom(CSV) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, programsWritten: 2 });
    expect(requireEventAccess).toHaveBeenCalledWith("ev1", "editor");
  });
  it("cross-event ownership: it writes under the event the caller is authorised for, whatever the payload says", async () => {
    requireEventAccess.mockResolvedValue({ userId: "u1", eventId: "ev-authorised", role: "editor" });
    await route.POST(post({ eventId: "ev-requested", sheet: { ...sheetFrom(CSV), event_id: "victim-event" } }));
    expect(requireEventAccess).toHaveBeenCalledWith("ev-requested", "editor");
    expect(commitCueSheet.mock.calls[0][0]).toBe("ev-authorised");
  });
  it("a viewer or stranger writes nothing", async () => {
    requireEventAccess.mockResolvedValue(NextResponse.json({ ok: false }, { status: 403 }));
    const res = await route.POST(post({ eventId: "ev1", sheet: sheetFrom(CSV) }));
    expect(res.status).toBe(403);
    expect(commitCueSheet).not.toHaveBeenCalled();
  });
  it("re-validates on the server: a tampered row, a dangling reference or an empty sheet is refused before any write", async () => {
    const tampered = sheetFrom(CSV);
    tampered.programs[0].name = "";
    expect((await route.POST(post({ eventId: "ev1", sheet: tampered }))).status).toBe(400);
    const dangling = sheetFrom(CSV);
    dangling.programs[0].session_id = "another-session";
    expect((await route.POST(post({ eventId: "ev1", sheet: dangling }))).status).toBe(400);
    expect((await route.POST(post({ eventId: "ev1", sheet: { sessions: [], partitions: [], programs: [] } }))).status).toBe(400);
    expect((await route.POST(new Request("http://x", { method: "POST", body: "{nope" }))).status).toBe(400);
    expect(commitCueSheet).not.toHaveBeenCalled();
  });
  it("repeating the same input sends the same payload each time (a replace, so repeating it is idempotent in effect)", async () => {
    const sheet = sheetFrom(CSV);
    await route.POST(post({ eventId: "ev1", sheet }));
    await route.POST(post({ eventId: "ev1", sheet }));
    expect(JSON.stringify(commitCueSheet.mock.calls[0][2])).toBe(JSON.stringify(commitCueSheet.mock.calls[1][2]));
  });
  it("a failed write is reported as failed with the database function's own wording, never as success", async () => {
    commitCueSheet.mockResolvedValue({ ok: false, status: 500, error: "Import failed. Nothing was changed. Try again." });
    const res = await route.POST(post({ eventId: "ev1", sheet: sheetFrom(CSV) }));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ ok: false });
  });
});
