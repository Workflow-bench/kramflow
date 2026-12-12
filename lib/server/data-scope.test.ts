import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { contactDelivery, linkAudienceOf, stripContacts } = await import("./data-scope");

describe("who may receive a presenter contact", () => {
  it("members: owner and editor yes, viewer never", () => {
    expect(contactDelivery({ kind: "member", role: "owner" })).toBe("include");
    expect(contactDelivery({ kind: "member", role: "editor" })).toBe("include");
    expect(contactDelivery({ kind: "member", role: "viewer" })).toBe("omit");
  });
  it("display links: only a BACKSTAGE link on the green-room screen; the screen name is client-supplied so it cannot widen a public link", () => {
    expect(contactDelivery({ kind: "display-link", linkAudience: "backstage", displayType: "green-room" })).toBe("include");
    expect(contactDelivery({ kind: "display-link", linkAudience: "public", displayType: "green-room" })).toBe("omit");
    for (const t of ["general", "av", "presenter", undefined, "GREEN-ROOM", "green-room "]) expect(contactDelivery({ kind: "display-link", linkAudience: "backstage", displayType: t })).toBe("omit");
  });
  it("a link's audience is public unless it says backstage exactly", () => {
    expect(linkAudienceOf({})).toBe("public");
    expect(linkAudienceOf({ audience: "backstage" })).toBe("backstage");
    for (const v of [null, undefined, "Backstage", "admin", true, 1]) expect(linkAudienceOf({ audience: v })).toBe("public");
  });
  it("stripContacts removes every contact and keeps the rest", () => {
    const s = [{ id: "s", sheetName: "", eventName: "", dayLabel: "", sessionLabel: "", partitions: [], items: [{ id: "a", presenterContact: "x", presenter: "Ada" }, { id: "b", presenterContact: null, presenter: null }] }] as never;
    const out = stripContacts(s);
    expect(JSON.stringify(out)).not.toContain('"x"');
    expect((out[0].items[0] as unknown as { presenter: string }).presenter).toBe("Ada");
  });
});
