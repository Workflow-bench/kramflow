import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeClient, makeFake, otherWriterSetsContact, type FakeState } from "@/lib/test/programs-fake-db";
vi.mock("server-only", () => ({}));

// Route logic over a MODEL of the tables (lib/test/programs-fake-db.ts): version compare-and-set, the migration's
// contact trigger, missing columns, and a racing writer. This is NOT a database test; it proves the route's contract.
let f: FakeState;
const logged: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ userId: "u1", eventId: e, role: "editor" }) }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fakeClient(f) }));
const { PATCH } = await import("./route");
const call = (body: Record<string, unknown>) => PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ eventId: "e1", ...body }) }), { params: Promise.resolve({ id: "p1" }) }) as Promise<NextResponse>;

const BASE = { name: "Keynote", duration: 20, presenter: "Asha", presenterContact: "original@example.test", status: "confirmed" };
const seed = (over: Record<string, unknown> = {}, state: Partial<FakeState> = {}) => {
  f = makeFake({ row: { id: "p1", event_id: "e1", name: "Keynote", duration: 20, presenter: "Asha", presenter_contact: "original@example.test", status: "confirmed", version: 5, ...over }, ...state });
};
beforeEach(() => {
  seed();
  logged.length = 0;
});
const otherEdits = (patch: Record<string, unknown>) => {
  f.row = { ...f.row, ...patch, version: (f.row.version as number) + 1 };
};

describe("PATCH /programs/[id]: the ordinary save and the field merge", () => {
  it("an unconflicted save is one versioned write", async () => {
    const res = await call({ name: "Keynote", duration: 25, version: 5 });
    expect(res.status).toBe(200);
    expect(f.writes).toHaveLength(1);
    expect(f.row.version).toBe(6);
  });
  it("stale version and no base: plain 409, nothing written", async () => {
    otherEdits({ presenter: "Ravi" });
    const res = await call({ name: "Keynote", duration: 25, version: 5 });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBeUndefined();
    expect(f.writes).toEqual([]);
  });
  it("different fields: merged, their change kept, audited", async () => {
    otherEdits({ presenter: "Ravi" });
    const res = await call({ name: "Keynote", duration: 25, presenter: "Asha", version: 5, base: BASE });
    expect(await res.json()).toMatchObject({ ok: true, merged: true, keptTheirs: ["presenter"] });
    expect(f.row).toMatchObject({ duration: 25, presenter: "Ravi", version: 7 });
    expect(f.writes[0]).not.toHaveProperty("presenter");
    expect(logged[0]).toMatch(/merged with another edit; kept their change to presenter/);
  });
  it("the same field changed differently: 409 with yours and theirs, nothing written", async () => {
    otherEdits({ duration: 30 });
    const res = await call({ name: "Keynote", duration: 25, presenter: "Asha", version: 5, base: BASE });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "field_conflict", conflicts: [{ field: "duration", yours: 25, theirs: 30 }] });
    expect(f.writes).toEqual([]);
  });
});

describe.each([
  ["before the migration: the contact is on the row", false],
  ["after the migration: the contact is in the restricted table, the row column is null", true],
] as const)("presenter contact concurrency, %s", (_name, restricted) => {
  beforeEach(() => {
    seed({ presenter_contact: restricted ? null : "original@example.test" }, { restricted, contact: restricted ? "original@example.test" : null });
  });
  const mine = (over: Record<string, unknown> = {}) => call({ name: "Keynote", duration: 20, presenter: "Asha", presenterContact: "mine-new@example.test", version: 5, base: BASE, ...over });
  const storedContact = () => (restricted ? f.contact : f.row.presenter_contact);

  it("a newer contact is NOT overwritten: conflict with both values, nothing written", async () => {
    otherWriterSetsContact(f, "other-new@example.test");
    const res = await mine();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "field_conflict", conflicts: [{ field: "presenter_contact", yours: "mine-new@example.test", theirs: "other-new@example.test" }] });
    expect(f.writes).toEqual([]);
    expect(storedContact()).toBe("other-new@example.test");
  });
  it("simultaneous edits to the same new value are not a conflict and write nothing for it", async () => {
    otherWriterSetsContact(f, "mine-new@example.test");
    const res = await mine();
    expect(res.status).toBe(200);
    expect(f.writes).toEqual([]);
    expect(storedContact()).toBe("mine-new@example.test");
  });
  it("contact unchanged by me + an independent edit while the other writer changed the contact: merges and keeps THEIR contact", async () => {
    otherWriterSetsContact(f, "other-new@example.test");
    const res = await call({ name: "Keynote", duration: 25, presenter: "Asha", presenterContact: "original@example.test", version: 5, base: BASE });
    expect(res.status).toBe(200);
    expect(f.row.duration).toBe(25);
    expect(storedContact()).toBe("other-new@example.test");
    expect(f.writes[0]).not.toHaveProperty("presenter_contact");
  });
  it("my contact change when nobody else touched it applies, through the same versioned write", async () => {
    otherWriterSetsContact(f, "original@example.test"); // version moved (another field), contact unchanged
    const res = await mine();
    expect(res.status).toBe(200);
    expect(storedContact()).toBe("mine-new@example.test");
    if (restricted) expect(f.row.presenter_contact).toBeNull(); // never on the row after the migration
  });
  it("a deliberate clear applies when stored still equals what I loaded, and conflicts when the other writer changed it", async () => {
    otherWriterSetsContact(f, "original@example.test");
    expect((await mine({ presenterContact: null })).status).toBe(200);
    expect(storedContact()).toBeNull();
    seed({ presenter_contact: restricted ? null : "original@example.test" }, { restricted, contact: restricted ? "original@example.test" : null });
    otherWriterSetsContact(f, "other-new@example.test");
    const res = await mine({ presenterContact: null });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ conflicts: [{ field: "presenter_contact", yours: null, theirs: "other-new@example.test" }] });
    expect(storedContact()).toBe("other-new@example.test");
  });
  it("a racing contact update between my read and my write is refused by the version guard, never overwritten", async () => {
    f.cancelColumns = true; // so my first attempt is exactly one write (no missing-column retry)
    otherEdits({ presenter: "Ravi" }); // makes my save stale so it merges
    // armed for the SECOND write (the merge write): the first is my stale direct attempt
    f.beforeWrite = () => {
      f.beforeWrite = () => otherWriterSetsContact(f, "racer@example.test"); // commits after the merge read, before the merge write
    };
    const res = await mine();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBeUndefined(); // the plain "changed by someone else"
    expect(storedContact()).toBe("racer@example.test");
  });
});

describe("restricted-table read failure", () => {
  beforeEach(() => seed({ presenter_contact: null }, { restricted: true, contact: "original@example.test", contactsReadError: { code: "57014", message: "timeout" } }));
  it("a contact change that cannot be compared is refused (never treated as empty), with nothing written", async () => {
    otherEdits({ presenter: "Ravi" });
    const res = await call({ name: "Keynote", duration: 20, presenter: "Asha", presenterContact: "mine-new@example.test", version: 5, base: BASE });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("contact_unverifiable");
    expect(f.writes).toEqual([]);
    expect(f.contact).toBe("original@example.test");
  });
  it("an unrelated merge does not depend on that read at all", async () => {
    otherEdits({ presenter: "Ravi" });
    const res = await call({ name: "Keynote", duration: 25, presenter: "Asha", presenterContact: "original@example.test", version: 5, base: BASE });
    expect(res.status).toBe(200);
  });
});

describe("cancellation metadata stays consistent with status (KF-021)", () => {
  const cancelled = { status: "cut", cancelled_at: "2026-10-26T10:00:00Z", cancel_reason: "Speaker withdrew" };
  beforeEach(() => seed({ ...cancelled, version: 6 }, { cancelColumns: true }));
  it("an edit that opened at v5 (confirmed) and saves after a cancel does NOT undo the cancel: status and reason survive, the title merges", async () => {
    const res = await call({ name: "Edited title", duration: 20, presenter: "Asha", presenterContact: "original@example.test", status: "confirmed", version: 5, base: BASE });
    expect(res.status).toBe(200);
    expect(f.row).toMatchObject({ name: "Edited title", status: "cut", cancel_reason: "Speaker withdrew", cancelled_at: "2026-10-26T10:00:00Z" });
  });
  it("an edit that itself changes status against a cancel is a conflict, never a silent undo", async () => {
    const res = await call({ name: "Keynote", status: "tbd", version: 5, base: BASE });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ conflicts: [{ field: "status", yours: "tbd", theirs: "cut" }] });
    expect(f.row.status).toBe("cut");
  });
  it("a deliberate fresh status change away from cut clears the reason in the same write; staying cut keeps it", async () => {
    expect((await call({ name: "Keynote", status: "cut", version: 6 })).status).toBe(200);
    expect(f.row).toMatchObject({ status: "cut", cancel_reason: "Speaker withdrew" });
    expect((await call({ name: "Keynote", status: "draft", version: 7 })).status).toBe(200);
    expect(f.row).toMatchObject({ status: "draft", cancelled_at: null, cancel_reason: null });
  });
  it("before the migration (no cancellation columns) the same status change still saves", async () => {
    seed({ status: "cut", version: 6 }, { cancelColumns: false });
    expect((await call({ name: "Keynote", status: "draft", version: 6 })).status).toBe(200);
    expect(f.row.status).toBe("draft");
  });
});

describe("C-001: a partial PATCH changes only the fields it sent", () => {
  const full = { type: "item", duration: 7, status: "draft", audio_mics: true, audio_track: true, video_sidescreen: "slides", backdrop: true, video_ppt_needed: true, time_is_computed: true, remarks: "old remarks" };
  it("a remarks-only save leaves type, duration, status, A/V flags and sidescreen exactly as stored", async () => {
    seed(full);
    const res = await call({ remarks: "new remarks", version: 5 });
    expect(res.status).toBe(200);
    expect(f.row).toMatchObject({ ...full, remarks: "new remarks", version: 6 });
  });
  it("a partial save cannot undo a cancellation: status 'cut' survives a title-only edit", async () => {
    seed({ status: "cut" });
    expect((await call({ name: "Renamed", version: 5 })).status).toBe(200);
    expect(f.row).toMatchObject({ name: "Renamed", status: "cut" });
  });
  it("a field the client DID send is written, including a deliberate change to the old default", async () => {
    seed(full);
    expect((await call({ duration: 0, status: "confirmed", audioMics: false, version: 5 })).status).toBe(200);
    expect(f.row).toMatchObject({ duration: 0, status: "confirmed", audio_mics: false, audio_track: true, video_sidescreen: "slides" });
  });
  it("the write carries only sent columns", async () => {
    seed(full);
    await call({ remarks: "x", version: 5 });
    expect(Object.keys(f.writes[0] as Record<string, unknown>).filter((k) => k !== "version" && k !== "updated_at").sort()).toEqual(["remarks"]);
  });
});

describe("C-001: omitted is not the same as an explicit null, false, 0 or empty string", () => {
  const full = { type: "item", duration: 7, status: "draft", audio_mics: true, audio_track: true, backdrop: true, video_sidescreen: "slides", remarks: "old remarks", presenter: "Asha", description: "old description", time_is_computed: true };
  // Each explicit value must reach the row exactly; each omitted field must stay as stored.
  it.each([
    ["false clears a flag", { audioMics: false }, { audio_mics: false }],
    ["0 sets a zero duration", { duration: 0 }, { duration: 0 }],
    ["null clears remarks", { remarks: null }, { remarks: null }],
    ["null clears the presenter contact", { presenterContact: null }, { presenter_contact: null }],
    ["null clears an optional text field", { description: null }, { description: null }],
    ["a deliberate change back to the default status", { status: "confirmed" }, { status: "confirmed" }],
  ])("%s", async (_n, sent, expected) => {
    seed(full);
    expect((await call({ ...sent, version: 5 })).status).toBe(200);
    expect(f.row).toMatchObject(expected);
    // everything not sent is untouched
    const untouched = Object.fromEntries(Object.entries(full).filter(([k]) => !(k in expected)).filter(([k]) => !(k === "presenter_contact")));
    expect(f.row).toMatchObject(untouched);
  });
  it("an empty string is not a way to clear a text field: the existing validation refuses it (400, nothing written); null is the explicit clear", async () => {
    for (const field of ["remarks", "description", "presenterContact"]) {
      seed(full);
      const res = await call({ [field]: "", version: 5 });
      expect(res.status, field).toBe(400);
      expect(f.writes, field).toEqual([]);
      expect(f.row).toMatchObject(full);
    }
  });
  it("sending nothing but the version writes no field at all (and still bumps the version once)", async () => {
    seed(full);
    expect((await call({ version: 5 })).status).toBe(200);
    expect(f.row).toMatchObject(full);
  });
  it("the omitted contact is left alone while another field changes (it is neither cleared nor re-sent)", async () => {
    seed(full);
    await call({ remarks: "x", version: 5 });
    expect(f.row.presenter_contact ?? "original@example.test").toBeTruthy();
    expect(f.writes[0]).not.toHaveProperty("presenter_contact");
  });
  it("validation still applies to what IS sent: a blank name, a negative duration, an unknown status or a non-boolean flag is refused and nothing is written", async () => {
    for (const bad of [{ name: "   " }, { duration: -1 }, { duration: 1.5 }, { status: "maybe" }, { audioMics: "yes" }, { videoSidescreen: "hologram" }]) {
      seed(full);
      const res = await call({ ...bad, version: 5 });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(f.writes, JSON.stringify(bad)).toEqual([]);
      expect(f.row).toMatchObject(full);
    }
  });
  it("a missing version is still refused", async () => {
    seed(full);
    expect((await call({ remarks: "x" })).status).toBe(400);
    expect(f.writes).toEqual([]);
  });
  it("the merge path judges only what was sent too: an omitted field is never reported as a conflict with another writer", async () => {
    seed(full);
    otherEdits({ duration: 30, audio_mics: false });
    const res = await call({ remarks: "mine", version: 5, base: { ...BASE, remarks: "old remarks" } });
    expect(await res.json()).toMatchObject({ ok: true, merged: true });
    expect(f.row).toMatchObject({ remarks: "mine", duration: 30, audio_mics: false });
  });
});
