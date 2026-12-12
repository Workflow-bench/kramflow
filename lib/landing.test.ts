import { describe, expect, it } from "vitest";
import { landingFor } from "./landing";
import { ROLE_CAPABILITIES } from "@/lib/domain/capabilities";

const caps = (role: keyof typeof ROLE_CAPABILITIES) => new Set<string>(ROLE_CAPABILITIES[role]);
const at = (role: keyof typeof ROLE_CAPABILITIES, o: { hasOwnCall?: boolean; eventHasCues?: boolean } = {}) => landingFor({ capabilities: caps(role), hasOwnCall: o.hasOwnCall ?? false, eventHasCues: o.eventHasCues ?? true }).path;
describe("role landing (KF-037)", () => {
  it("each preset starts where its decisions are", () => {
    expect(at("owner")).toBe("/operator");
    expect(at("owner", { eventHasCues: false })).toBe("/operator/cue-sheet");
    expect(at("controller")).toBe("/operator");
    expect(at("caller")).toBe("/operator");
    expect(at("editor")).toBe("/operator/cue-sheet");
    expect(at("specialist")).toBe("/lens");
    expect(at("viewer")).toBe("/script");
    expect(at("observer")).toBe("/script");
  });
  it("a presenter, or anyone with their own call and no planning/running rights, starts on their call", () => {
    expect(at("presenter")).toBe("/me");
    expect(at("viewer", { hasOwnCall: true })).toBe("/me");
    expect(at("editor", { hasOwnCall: true })).toBe("/operator/cue-sheet");
  });
  it("every answer says why, in a sentence", () => {
    for (const r of Object.keys(ROLE_CAPABILITIES) as (keyof typeof ROLE_CAPABILITIES)[]) expect(landingFor({ capabilities: caps(r), hasOwnCall: false, eventHasCues: true }).why.length).toBeGreaterThan(15);
  });
});
