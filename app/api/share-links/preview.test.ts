import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import type { Program, Session } from "@/lib/types";

// KF-237: the preview a link's owner sees is built by the same projection the live display route applies. Real handler; auth/db faked.
let role: "owner" | "editor" | "none";
let link: Record<string, unknown> | null;
const prog = (id: string): Program => ({ id, order: 1, type: "item", title: "Opening", kicker: null, itemCode: null, presenter: "Ada", presenterRequirement: "Lavalier", presenterContact: "+1 555 0100", sectionLabel: null, partitionId: null, scheduledStart: "9:00 AM", scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: true, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: "Lectern", curtains: null, stageNotes: "Enter left", team: "Crew B", notes: "OPERATOR PRIVATE", status: "confirmed", colorTag: null, auditoriumId: null });
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string, min: string) => (role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : min === "owner" && role !== "owner" ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "u", eventId: e, role }) }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async (_c: unknown, _e: string, o: { contacts?: string }): Promise<Session[]> => [{ id: "s", sheetName: "s", eventName: "E", dayLabel: "D", sessionLabel: "S", partitions: [], items: [{ ...prog("c1"), presenterContact: o.contacts === "include" ? "+1 555 0100" : null }] }] }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({ from: () => { const q: Record<string, unknown> = {}; q.select = () => q; q.eq = () => q; q.maybeSingle = async () => ({ data: link, error: null }); return q; } }) }));
const { GET } = await import("./[id]/preview/route");
const get = async () => { const r = await GET(new Request("http://x"), { params: Promise.resolve({ id: "l1" }) }); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { role = "owner"; link = { id: "l1", event_id: "e1", audience: null, expires_at: new Date(Date.now() + 86_400_000).toISOString(), revoked_at: null }; });

describe("share link preview", () => {
  it("only the event owner may ask; a non-member and an editor are refused, an unknown link is 404", async () => {
    role = "editor";
    expect((await get()).status).toBe(403);
    role = "none";
    expect((await get()).status).toBe(404);
    role = "owner";
    link = null;
    expect((await get()).status).toBe(404);
  });
  it("a normal link: no phone numbers on any screen, and operator-private fields are listed as never sent", async () => {
    const b = await get();
    expect(b.audience).toBe("public");
    for (const s of b.screens) {
      expect(s.contactsDelivered, s.type).toBe(false);
      expect(s.included, s.type).not.toContain("presenterContact");
      expect(s.included, s.type).not.toContain("notes");
      expect(s.included, s.type).not.toContain("team");
      expect(JSON.stringify(s.sample), s.type).not.toMatch(/555 0100|OPERATOR PRIVATE|Crew B/);
      expect(s.withheld.find((w: { field: string }) => w.field === "notes").reason).toMatch(/never sent/);
    }
  });
  it("a backstage link: phone numbers on the Green Room screen only", async () => {
    link = { ...link, audience: "backstage" };
    const b = await get();
    const by = Object.fromEntries(b.screens.map((s: { type: string }) => [s.type, s]));
    expect(by["green-room"].contactsDelivered).toBe(true);
    expect(by["green-room"].sample[0].presenterContact).toBe("+1 555 0100");
    for (const t of ["general", "presenter", "av"]) {
      expect(by[t].contactsDelivered, t).toBe(false);
      expect(JSON.stringify(by[t].sample), t).not.toContain("555 0100");
    }
  });
  it("each screen lists what it receives, matching the projection (general is the narrowest, AV carries equipment fields)", async () => {
    const b = await get();
    const by = Object.fromEntries(b.screens.map((s: { type: string; included: string[] }) => [s.type, s.included]));
    expect(by.general).not.toContain("stageNotes");
    expect(by.presenter).toContain("stageNotes");
    expect(by.av).toEqual(expect.arrayContaining(["audio", "video", "lights"]));
    expect(by.general.length).toBeLessThan(by.av.length);
  });
  it("says whether the link is still active", async () => {
    expect((await get()).active).toBe(true);
    link = { ...link, revoked_at: new Date().toISOString() };
    expect((await get()).active).toBe(false);
  });
});
