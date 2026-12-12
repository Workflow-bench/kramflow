import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let access: unknown;
let asked: { contacts?: string }[] = [];
const SECRET = "+1 555 0100 SECRET";
vi.mock("@/lib/server/verify-display-access", () => ({ verifyDisplayAccess: async () => access }));
vi.mock("@/lib/data/sessions", () => ({
  // The data layer honours the requested delivery, as the real one does.
  fetchSessions: async (_c: unknown, _e: string, o: { contacts?: string } = {}) => {
    asked.push(o);
    return [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "D", sessionLabel: "S", partitions: [], items: [{ id: "c1", presenter: "Ada", presenterContact: o.contacts === "include" ? SECRET : null }] }];
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order"]) q[m] = () => q;
      q.single = async () => ({ data: { name: "E", venue: "V" }, error: null });
      q.maybeSingle = async () => ({ data: null, error: null });
      q.then = (res: (v: unknown) => void) => res({ data: [], error: null });
      return q;
    },
  }),
}));
const { GET } = await import("./route");
const call = (qs: string) => GET(new Request(`http://x/api/display-view?${qs}`));

beforeEach(() => {
  asked = [];
});

describe("display view: presenter contacts reach only the audience that may have them", () => {
  it("a PUBLIC share link never gets a contact, whichever screen it asks for (the screen name is client-supplied)", async () => {
    access = { ok: true, via: "token", eventId: "e1", linkAudience: "public" };
    for (const t of ["green-room", "general", "av", "presenter"]) {
      const text = await (await call(`token=abc&displayType=${t}`)).text();
      expect(text, t).not.toContain(SECRET);
    }
    expect(asked.every((a) => a.contacts === "omit")).toBe(true);
  });
  it("a BACKSTAGE link gets contacts on the green-room screen only", async () => {
    access = { ok: true, via: "token", eventId: "e1", linkAudience: "backstage" };
    expect(await (await call("token=abc&displayType=green-room")).text()).toContain(SECRET);
    for (const t of ["general", "av", "presenter"]) expect(await (await call(`token=abc&displayType=${t}`)).text(), t).not.toContain(SECRET);
    expect(await (await call("token=abc")).text()).not.toContain(SECRET);
  });
  it("a signed-in operator preview follows the member role: editor/owner yes, viewer no", async () => {
    access = { ok: true, via: "session", eventId: "e1", role: "editor" };
    expect(await (await call("eventId=e1&displayType=general")).text()).toContain(SECRET);
    access = { ok: true, via: "session", eventId: "e1", role: "viewer" };
    expect(await (await call("eventId=e1&displayType=green-room")).text()).not.toContain(SECRET);
    access = { ok: true, via: "session", eventId: "e1" }; // role missing: fail closed
    expect(await (await call("eventId=e1&displayType=green-room")).text()).not.toContain(SECRET);
  });
  it("an invalid link is refused with no data", async () => {
    access = { ok: false, reason: "revoked" };
    const res = await call("token=abc");
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(SECRET);
  });
});
