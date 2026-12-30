import { describe, it, expect } from "vitest";
import { programRowSchema, programInputSchema, programUpdateSchema, toProgramRow } from "./program";

function validProgramRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    sort_order: 1,
    session_id: "day1-morning",
    section_label: null,
    partition_id: null,
    type: "item",
    name: "Opening Remarks",
    description: null,
    presenter: null,
    presenter_requirement: null,
    presenter_contact: null,
    duration: 10,
    start_time: "9:00 AM",
    end_time: "9:10 AM",
    audio_mics: false,
    audio_track: false,
    video_sidescreen: "none",
    backdrop: false,
    video_ppt_needed: false,
    hall_lights: null,
    stage_lights: null,
    camera_angle: null,
    props: null,
    curtains: null,
    remarks: null,
    status: "confirmed",
    color_tag: null,
    ...overrides,
  };
}

describe("programRowSchema", () => {
  it("accepts a valid row shaped like the cue-sheet parser's output", () => {
    const result = programRowSchema.safeParse(validProgramRow());
    expect(result.success).toBe(true);
  });

  it("rejects a negative duration", () => {
    const result = programRowSchema.safeParse(validProgramRow({ duration: -5 }));
    expect(result.success).toBe(false);
  });

  it("rejects an empty name", () => {
    const result = programRowSchema.safeParse(validProgramRow({ name: "" }));
    expect(result.success).toBe(false);
  });

  it("rejects a name that's only whitespace (trimmed to empty)", () => {
    const result = programRowSchema.safeParse(validProgramRow({ name: "   " }));
    expect(result.success).toBe(false);
  });

  it("rejects an invalid type value", () => {
    const result = programRowSchema.safeParse(validProgramRow({ type: "banana" }));
    expect(result.success).toBe(false);
  });

  it("rejects an invalid video_sidescreen value", () => {
    const result = programRowSchema.safeParse(validProgramRow({ video_sidescreen: "hologram" }));
    expect(result.success).toBe(false);
  });

  it("rejects a non-uuid partition_id", () => {
    const result = programRowSchema.safeParse(validProgramRow({ partition_id: "not-a-uuid" }));
    expect(result.success).toBe(false);
  });

  it("accepts a null partition_id", () => {
    const result = programRowSchema.safeParse(validProgramRow({ partition_id: null }));
    expect(result.success).toBe(true);
  });

  it("rejects an unknown color_tag value", () => {
    const result = programRowSchema.safeParse(validProgramRow({ color_tag: "not-a-real-tag" }));
    expect(result.success).toBe(false);
  });
});

describe("programInputSchema defaults", () => {
  it("defaults type to 'item' and status to 'confirmed' when omitted", () => {
    const result = programInputSchema.safeParse({ sessionId: "s1", name: "Item" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.type).toBe("item");
      expect(result.data.status).toBe("confirmed");
      expect(result.data.duration).toBe(0);
    }
  });

  it("rejects a missing sessionId", () => {
    const result = programInputSchema.safeParse({ name: "Item" });
    expect(result.success).toBe(false);
  });

  it("rejects a missing name", () => {
    const result = programInputSchema.safeParse({ sessionId: "s1" });
    expect(result.success).toBe(false);
  });
});

describe("toProgramRow", () => {
  it("maps camelCase input keys to snake_case DB columns", () => {
    const row = toProgramRow({
      sessionId: "s1",
      sectionLabel: "Section A",
      presenterRequirement: "wireless mic",
      videoSidescreen: "slides",
      colorTag: "vip",
    });
    expect(row).toMatchObject({
      session_id: "s1",
      section_label: "Section A",
      presenter_requirement: "wireless mic",
      video_sidescreen: "slides",
      color_tag: "vip",
    });
  });

  it("only includes keys that were actually present on the input", () => {
    const row = toProgramRow({ name: "Only Name" });
    expect(Object.keys(row)).toEqual(["name"]);
  });

  it("passes through an explicit null (distinct from omitted)", () => {
    const row = toProgramRow({ sectionLabel: null });
    expect(row).toHaveProperty("section_label", null);
  });
});

// C-001 and its field-by-field contract. "" is NOT one rule shared by all text fields: each field refuses it for its own reason, and explicit null is accepted ONLY where the column may be cleared.
// Existing consumers never send "": components/forms/program-form.tsx turns an emptied text input or the "No section" / "No auditorium" choice into null before it sends (onChange: v === "" ? null : v, e.target.value || null).
describe("C-001: the partial-update contract, field by field", () => {
  // field -> [a valid value, may be cleared with explicit null?]
  const FIELDS: Record<string, [unknown, boolean]> = {
    sectionLabel: ["Opening", true], description: ["d", true], presenter: ["p", true], presenterRequirement: ["r", true], presenterContact: ["a@example.test", true],
    startTime: ["09:00", true], endTime: ["10:00", true], hallLights: ["h", true], stageLights: ["s", true], cameraAngle: ["c", true], props: ["x", true], remarks: ["m", true],
    partitionId: ["11111111-1111-4111-8111-111111111111", true], auditoriumId: ["22222222-2222-4222-8222-222222222222", true],
    curtains: ["open", true], colorTag: [null, true],
    name: ["n", false], sessionId: ["s1", false], type: ["break", false], status: ["draft", false], videoSidescreen: ["slides", false],
    duration: [0, false], sortOrder: [0, false],
    timeIsComputed: [false, false], audioMics: [false, false], audioTrack: [false, false], backdrop: [false, false], videoPptNeeded: [false, false],
  };
  it("an update with no field sent parses to no field at all: no default can overwrite an omitted value", () => {
    const r = programUpdateSchema.safeParse({});
    expect(r.success && Object.keys(r.data)).toEqual([]);
  });
  it.each(Object.entries(FIELDS))("%s: omitted stays omitted; the empty string is refused; null is %s", (field, [valid, clearable]) => {
    const own = (v: unknown) => programUpdateSchema.safeParse({ [field]: v });
    const omitted = programUpdateSchema.safeParse({});
    expect(omitted.success && field in omitted.data).toBe(false);
    expect(own("").success, `${field}: ""`).toBe(false);
    expect(own("   ").success, `${field}: whitespace only`).toBe(field === "sessionId"); // sessionId is the one id that is not trimmed (existing behaviour, unchanged)
    const n = own(null);
    expect(n.success, `${field}: null`).toBe(clearable);
    if (n.success) expect(n.data).toEqual({ [field]: null }); // explicit null is kept as null, not dropped and not defaulted
    if (valid !== null) {
      const ok = own(valid);
      expect(ok.success, `${field}: a valid value`).toBe(true);
      if (ok.success) expect(ok.data).toEqual({ [field]: valid });
    }
  });
  it("false and 0 are real values: they are kept, never treated as 'not sent'", () => {
    const r = programUpdateSchema.safeParse({ audioMics: false, duration: 0, backdrop: false, sortOrder: 0 });
    expect(r.success && r.data).toEqual({ audioMics: false, duration: 0, backdrop: false, sortOrder: 0 });
    expect(toProgramRow(r.success ? r.data : {})).toEqual({ audio_mics: false, duration: 0, backdrop: false, sort_order: 0 });
  });
  it("creating a cue still applies the documented defaults (they apply to create, never to update)", () => {
    const r = programInputSchema.parse({ sessionId: "s", name: "n" });
    expect(r).toMatchObject({ type: "item", duration: 0, status: "confirmed", audioMics: false, videoSidescreen: "none", timeIsComputed: false });
  });
});
