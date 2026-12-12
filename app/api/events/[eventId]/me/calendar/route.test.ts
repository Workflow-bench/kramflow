import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

const fake = makeReadinessFake();
vi.mock("@/lib/server/readiness-context", () => ({ loadContext: async () => ({ client: fake.client, ctx: { eventId: "e1", userId: "u-ana" } }) }));
const { GET } = await import("./route");
const call = () => GET(new Request("http://x"), { params: Promise.resolve({ eventId: "e1" }) });
beforeEach(() => {
  fake.reset();
  fake.seed("events", [{ id: "e1", timezone: "Europe/London" }]);
  fake.seed("people", [{ id: "p1", event_id: "e1", name: "Ana", user_id: "u-ana", removed_at: null }, { id: "p2", event_id: "e1", name: "Bo", user_id: "u-bo", phone: "+1 555 0100", removed_at: null }]);
  fake.seed("requirements", [{ id: "r1", event_id: "e1", title: "Camera 1", kind: "role", scope_level: "event", criticality: "critical", removed_at: null }]);
  fake.seed("requirement_assignments", [
    { id: "a1", event_id: "e1", requirement_id: "r1", label: "Ana", person_id: "p1", call_time: "2026-11-01T08:00:00Z", call_location: "Stage door", release_time: "2026-11-01T17:00:00Z", call_version: 2, response: null, removed_at: null },
    { id: "a2", event_id: "e1", requirement_id: "r1", label: "Bo", person_id: "p2", call_time: "2026-11-01T09:00:00Z", call_version: 1, response: null, removed_at: null },
    { id: "a3", event_id: "e1", requirement_id: "r1", label: "Ana", person_id: "p1", call_time: "2026-11-02T08:00:00Z", call_version: 1, response: "declined", removed_at: null },
  ]);
});
describe("my calls as a calendar file (KF-307)", () => {
  it("contains only the signed-in person's calls, with a stable UID, SEQUENCE from the call version, and declined calls as cancelled", async () => {
    const r = await call();
    expect(r.headers.get("content-type")).toContain("text/calendar");
    const t = await r.text();
    expect(t.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(t).toContain("UID:a1@e1.kramflow");
    expect(t).toContain("SEQUENCE:1");
    expect(t).toContain("STATUS:CANCELLED");
    expect(t).toContain("Event time zone: Europe/London");
    expect(t).not.toContain("a2@e1");
    expect(t).not.toContain("555");
  });
  it("says so when there is nothing, and when the data is unavailable", async () => {
    fake.reset();
    fake.seed("people", [{ id: "p1", event_id: "e1", name: "Ana", user_id: "u-ana", removed_at: null }]);
    fake.seed("requirements", []); fake.seed("requirement_assignments", []);
    expect((await call()).status).toBe(404);
    fake.missing.add("people");
    expect((await call()).status).toBe(501);
  });
});
