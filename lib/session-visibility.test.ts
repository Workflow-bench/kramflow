import { describe, expect, it } from "vitest";
import type { Session } from "@/lib/types";
import { archivedCount, pickableSessions, sessionStateSuffix } from "./session-visibility";

const s = (id: string, extra: Partial<Session> = {}) => ({ id, sheetName: "", eventName: "", dayLabel: "D", sessionLabel: id, items: [], partitions: [], ...extra }) as Session;
const all = [s("a"), s("b", { archivedAt: "2026-10-01T00:00:00Z" }), s("c", { cancelledAt: "2026-10-02T00:00:00Z" })];

describe("session visibility", () => {
  it("hides archived by default, keeps cancelled (marked)", () => {
    expect(pickableSessions(all).map((x) => x.id)).toEqual(["a", "c"]);
    expect(sessionStateSuffix(all[2])).toBe(" (cancelled)");
    expect(sessionStateSuffix(all[1])).toBe(" (archived)");
    expect(sessionStateSuffix(all[0])).toBe("");
  });
  it("an archived show that is live or open never vanishes", () => {
    expect(pickableSessions(all, ["b"]).map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
  it("can include archived on request, and counts them", () => {
    expect(pickableSessions(all, [], true)).toHaveLength(3);
    expect(archivedCount(all)).toBe(1);
  });
});
