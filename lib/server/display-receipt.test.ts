import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { receiptFor } from "./display-receipt";

describe("receiptFor (KF-245)", () => {
  it("a public general screen never gets contacts, operator notes, stage notes or equipment", () => {
    const r = receiptFor("general", "public");
    expect(r.delivered).toContain("Title");
    expect(r.delivered).toContain("Start");
    for (const f of ["Presenter contact", "Operator notes", "Team", "Stage notes", "Audio"]) expect(r.delivered).not.toContain(f);
    expect(r.withheld.find((w) => w.field === "Operator notes")?.why).toContain("never sent");
    expect(r.contactIncluded).toBe(false);
  });
  it("only the green-room screen of a backstage link receives the contact; a public green-room link does not", () => {
    expect(receiptFor("green-room", "backstage").delivered).toContain("Presenter contact");
    expect(receiptFor("green-room", "backstage").contactIncluded).toBe(true);
    const pub = receiptFor("green-room", "public");
    expect(pub.delivered).not.toContain("Presenter contact");
    expect(pub.withheld.find((w) => w.field === "Presenter contact")?.why).toContain("Public links never");
    expect(receiptFor("presenter", "backstage").delivered).not.toContain("Presenter contact");
  });
  it("operator-private fields are withheld for every screen and audience", () => {
    for (const s of ["presenter", "green-room", "av", "general", "custom"] as const) for (const a of ["public", "backstage"] as const) {
      const r = receiptFor(s, a);
      expect(r.delivered).not.toContain("Operator notes");
      expect(r.delivered).not.toContain("Team");
    }
  });
  it("the AV screen carries equipment and the presenter screen carries what the presenter needs", () => {
    expect(receiptFor("av", "public").delivered).toEqual(expect.arrayContaining(["Audio", "Video", "Lights"]));
    expect(receiptFor("presenter", "public").delivered).toContain("What the presenter needs");
  });
});
