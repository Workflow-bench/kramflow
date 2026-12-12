import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EVIDENCE, mayNamePerson, type EvidenceKind } from "./recipient-evidence";

describe("recipient evidence (KF-250)", () => {
  it("only identified evidence may carry a name; a link access never does", () => {
    expect(mayNamePerson("link-accessed")).toBe(false);
    for (const k of ["person-delivered", "person-opened", "person-acknowledged"] as EvidenceKind[]) expect(mayNamePerson(k)).toBe(true);
  });
  it("every kind says what it does not prove", () => {
    for (const e of Object.values(EVIDENCE)) expect(e.doesNotSay.length).toBeGreaterThan(10);
  });
  it("the no-login output read path writes no acknowledgement of any kind", () => {
    const src = readFileSync(join(process.cwd(), "app/api/display-view/route.ts"), "utf8");
    expect(/recordAck|acknowledg/i.test(src)).toBe(false);
  });
  it("the acknowledgement routes demand a signed-in event member before any record is written", () => {
    const src = readFileSync(join(process.cwd(), "app/api/events/[eventId]/acknowledgements/route.ts"), "utf8");
    const guard = src.indexOf("requireEventAccess(");
    const write = src.indexOf("recordAck(");
    expect(guard).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(guard);
  });
});
