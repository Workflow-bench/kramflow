import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeClient, makeFake, type FakeState } from "@/lib/test/programs-fake-db";
import { DEFAULT_CONFIG } from "@/lib/form-config";
vi.mock("server-only", () => ({}));

// Settings 05: where a saved custom Form fields definition is enforced on the server, and where it is NOT. A MODEL of the tables (not a database): it proves the routes' contract.
let f: FakeState;
let storedConfig: unknown = null;
let eventsRead: "ok" | "error" | "throw" | "hang" | "no-row" | "absent" = "ok";
let eventReads = 0;
const activity: string[] = [];
const inserted: Record<string, unknown>[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ userId: "u1", eventId: e, role: "editor" }) }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async () => { activity.push("activity"); } }));
vi.mock("@/lib/server/auditorium-guard", () => ({ auditoriumRefusal: async () => null, isAuditoriumViolation: () => false, auditoriumViolationResponse: () => new Response(null, { status: 400 }) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => {
    const base = fakeClient(f) as unknown as Record<string, unknown> & { from: (t: string) => unknown };
    return {
      ...base,
      rpc: async (_n: string, args: Record<string, unknown>) => { inserted.push(args); return { data: [{ id: "new", ...args }], error: null }; },
      from: (t: string) => {
        if (t !== "events") return base.from(t);
        const q: Record<string, unknown> = {};
        q.select = () => q; q.eq = () => q;
        q.maybeSingle = () => {
          eventReads++;
          if (eventsRead === "error") return Promise.resolve({ data: null, error: { message: "boom" } });
          if (eventsRead === "throw") return Promise.reject(new Error("socket closed"));
          if (eventsRead === "hang") return new Promise(() => {});
          if (eventsRead === "no-row") return Promise.resolve({ data: null, error: null });
          if (eventsRead === "absent") return Promise.resolve({ data: {}, error: null });
          return Promise.resolve({ data: { form_config: storedConfig }, error: null });
        };
        return q;
      },
    };
  },
}));
const { POST } = await import("./route");
const { PATCH } = await import("./[id]/route");
const add = (body: Record<string, unknown>) => POST(new Request("http://x", { method: "POST", body: JSON.stringify({ eventId: "e1", type: "item", name: "Opening", sessionId: "s1", ...body }) }));
const edit = (body: Record<string, unknown>) => PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ eventId: "e1", version: 5, ...body }) }), { params: Promise.resolve({ id: "p1" }) });
const def = (patch: Record<string, Record<string, unknown>>) => ({ eventName: "E", definitionVersion: 2, definitionRevision: "r", fields: DEFAULT_CONFIG.map((x) => ({ ...x, ...(patch[x.key] ?? {}) })) });
beforeEach(() => {
  storedConfig = null; eventsRead = "ok"; eventReads = 0; activity.length = 0; inserted.length = 0;
  f = makeFake({ row: { id: "p1", event_id: "e1", name: "Keynote", duration: 20, status: "confirmed", version: 5 } });
});

describe("Add cue: this event's required fields are enforced on the server", () => {
  it("the standard form (null) requires nothing extra", async () => {
    expect((await add({})).status).toBe(200);
  });
  it("a required optional field that is blank is refused with its own field error, and nothing is added", async () => {
    storedConfig = def({ presenter: { required: true } });
    const res = await add({});
    expect(res.status).toBe(400);
    const j = await res.json();
    expect(j).toMatchObject({ ok: false, code: "required_field", errors: { fieldErrors: { presenter: ["Presenter is required"] } } });
    expect(inserted).toEqual([]);
    expect((await add({ presenter: "Asha" })).status).toBe(200);
    expect((await add({ presenter: "   " })).status).toBe(400);
  });
  it("false and zero are answers; a hidden required field never blocks; a visible one does", async () => {
    storedConfig = def({ audioMics: { required: true }, duration: { required: true }, cameraAngle: { required: true, visibleIf: { field: "videoSidescreen", equals: "live_feed" } } });
    expect((await add({ audioMics: false, duration: 0, videoSidescreen: "none" })).status).toBe(200);
    expect((await add({ videoSidescreen: "live_feed" })).status).toBe(400);
    expect((await add({ videoSidescreen: "live_feed", cameraAngle: "wide" })).status).toBe(200);
  });
});

// R1 (M2): the earlier version of this file asserted that an unreadable or invalid definition ALLOWED the cue (fail-open). That was not an approved relaxation: Add and the cue-form Edit claim to enforce the event's
// required fields, so only a SUCCESSFUL read that says form_config is an explicit null may mean "standard fields, no extra requirements". Each unknown-definition case now refuses BEFORE any write.
const UNKNOWN: [string, () => void, number, string][] = [
  ["a failed database read", () => { eventsRead = "error"; }, 424, "form_definition_unreadable"],
  ["a read that throws", () => { eventsRead = "throw"; }, 424, "form_definition_unreadable"],
  ["a read that never answers (bounded)", () => { eventsRead = "hang"; }, 424, "form_definition_unreadable"],
  ["an absent form_config", () => { eventsRead = "absent"; }, 424, "form_definition_unreadable"],
  ["a missing event row", () => { eventsRead = "no-row"; }, 404, "event_not_found"],
  ["an invalid custom definition", () => { storedConfig = { eventName: "E", fields: [{ key: "unpersistedField", label: "x", type: "text", required: true, group: "Basics" }] }; }, 422, "form_definition_invalid"],
  ["an empty custom definition", () => { storedConfig = { eventName: "E", fields: [] }; }, 422, "form_definition_invalid"],
];
const noWrites = () => { expect(inserted).toEqual([]); expect(f.writes).toEqual([]); expect(activity).toEqual([]); };
describe("an unknown definition is never waived (fail-closed, before any write)", () => {
  for (const [label, arm, status, code] of UNKNOWN) {
    it(`Add cue: ${label} is refused (${status} ${code}); no insert, no activity`, async () => {
      arm();
      vi.useFakeTimers();
      const pending = add({ presenter: "Asha" });
      await vi.advanceTimersByTimeAsync(9000);
      const res = await pending;
      vi.useRealTimers();
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ ok: false, code });
      noWrites();
    });
    it(`cue-form Edit: ${label} is refused (${status} ${code}); no update, merge, version bump or activity`, async () => {
      arm();
      vi.useFakeTimers();
      const pending = edit({ name: "Keynote", presenter: "Asha", base: { name: "Keynote" } });
      await vi.advanceTimersByTimeAsync(9000);
      const res = await pending;
      vi.useRealTimers();
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ ok: false, code });
      noWrites();
    });
  }
  it("controls: an explicit null (standard fields) and a valid custom definition still let a cue through", async () => {
    storedConfig = null;
    expect((await add({})).status).toBe(200);
    expect((await edit({ name: "Keynote", duration: 25, base: { name: "Keynote" } })).status).toBe(200);
    storedConfig = def({ presenter: { required: true } });
    expect((await add({ presenter: "Asha" })).status).toBe(200);
    expect((await add({})).status).toBe(400);
  });
  it("scope controls: writers that are not the cue form do not consult the definition at all (an unreadable one cannot block them)", async () => {
    eventsRead = "error";
    const before = eventReads;
    expect((await edit({ name: "Keynote", duration: 30 })).status).toBe(200); // PATCH without `base`
    expect(eventReads).toBe(before);
  });
  it("the refusal never retries or resends by itself: one read per request", async () => {
    eventsRead = "error";
    await add({});
    expect(eventReads).toBe(1);
  });
});

describe("Edit cue: enforced for the cue form (it carries `base`), on the fields the save carries; other writers are not held to it", () => {
  const BASE = { name: "Keynote", duration: 20, status: "confirmed" };
  it("a cue form edit that blanks a required field is refused and nothing is written", async () => {
    storedConfig = def({ presenter: { required: true } });
    const res = await edit({ name: "Keynote", presenter: null, base: BASE });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "required_field", errors: { fieldErrors: { presenter: ["Presenter is required"] } } });
    expect(f.writes).toEqual([]);
  });
  it("a cue form edit that carries a value is saved", async () => {
    storedConfig = def({ presenter: { required: true } });
    expect((await edit({ name: "Keynote", presenter: "Asha", base: BASE })).status).toBe(200);
  });
  it("a field the save does not carry is not judged (an existing cue is never rejected for what it already lacked)", async () => {
    storedConfig = def({ presenter: { required: true } });
    expect((await edit({ name: "Keynote", duration: 25, base: BASE })).status).toBe(200);
  });
  it("a PATCH without `base` (bulk tools, API clients) is not held to the form's required flags", async () => {
    storedConfig = def({ presenter: { required: true } });
    expect((await edit({ name: "Keynote", presenter: null })).status).toBe(200);
  });
});
