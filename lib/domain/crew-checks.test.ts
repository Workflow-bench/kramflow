import { describe, expect, it } from "vitest";
import { crewFindings } from "./crew-checks";

const now = Date.parse("2026-11-01T12:00:00Z");
const offer = (id: string, state: string, data: Record<string, unknown>) => ({ id, kind: "assignment_offer", state, data: { person: "Ana", role: "Audio", ...data } });
describe("crewFindings", () => {
  it("reports an unanswered offer past its deadline, an overlap, a credential about to lapse and a long stretch", () => {
    const f = crewFindings([
      offer("o1", "offered", { deadline: "2026-11-01T10:00:00Z" }),
      offer("o2", "accepted", { startsAt: "2026-11-01T08:00:00Z", endsAt: "2026-11-01T16:00:00Z" }),
      offer("o3", "confirmed", { startsAt: "2026-11-01T15:00:00Z", endsAt: "2026-11-01T18:00:00Z" }),
      { id: "k1", kind: "credential", state: null, data: { person: "Ana", name: "Rigging", expiresOn: "2026-11-15" } },
    ], now);
    expect(f.expiredOffers.map((o) => o.id)).toEqual(["o1"]);
    expect(f.conflicts[0]).toMatchObject({ kind: "overlap", person: "Ana" });
    expect(f.signals.some((s) => s.kind === "long-stretch")).toBe(true);
    expect(f.credentials[0]).toMatchObject({ person: "Ana", status: "expiring" });
  });
  it("is empty for no records, and does not report draft or declined offers as conflicts", () => {
    expect(crewFindings([], now)).toEqual({ expiredOffers: [], conflicts: [], signals: [], credentials: [] });
    const f = crewFindings([offer("a", "draft", { startsAt: "2026-11-01T08:00:00Z", endsAt: "2026-11-01T12:00:00Z" }), offer("b", "declined", { startsAt: "2026-11-01T09:00:00Z", endsAt: "2026-11-01T13:00:00Z" })], now);
    expect(f.conflicts).toEqual([]);
  });
});
