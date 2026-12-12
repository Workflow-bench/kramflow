import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { mapProfileRow, validateProfileInput } from "./display-profile-validation";
import { ZONE_TEMPLATES } from "@/lib/display-engine/types";

const tpl = ZONE_TEMPLATES[0];
const body = (o: Record<string, unknown> = {}) => ({ name: "Lobby", template: tpl.id, zones: {}, viewingDistance: "far", ...o });
describe("profile formatting (KF-246)", () => {
  it("accepts a valid format and drops anything outside the closed set", () => {
    const v = validateProfileInput(body({ format: { fontScale: 1.5, mirror: true, contrast: "neon", extra: "x" } }));
    expect(v.ok && v.input.format).toEqual({ fontScale: 1.5, contrast: "normal", aspect: "auto", mirror: true, spacing: "normal" });
  });
  it("no format sent is the default format, not an error", () => {
    const v = validateProfileInput(body());
    expect(v.ok && v.input.format?.fontScale).toBe(1);
  });
  it("a row without the prepared column maps to the default format", () => {
    expect(mapProfileRow({ id: "p", name: "x" }).format).toEqual({ fontScale: 1, contrast: "normal", aspect: "auto", mirror: false, spacing: "normal" });
    expect(mapProfileRow({ id: "p", format: { fontScale: 2 } }).format.fontScale).toBe(2);
  });
});
