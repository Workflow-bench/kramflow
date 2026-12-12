import { describe, expect, it } from "vitest";
import { eventFormConfigSchema } from "@/lib/validation/form-config";
import { DEFAULT_CONFIG } from "@/lib/form-config";

const base = { eventName: "E", fields: DEFAULT_CONFIG };
describe("KF-024 reference fields and department association", () => {
  it("the standard fields are valid and the three link fields are references to this event's own things", () => {
    expect(eventFormConfigSchema.safeParse(base).success).toBe(true);
    expect(DEFAULT_CONFIG.filter((f) => f.type === "reference").map((f) => `${f.key}->${f.referenceTo}`)).toEqual(["sessionId->show", "partitionId->section", "auditoriumId->auditorium"]);
  });
  it("a reference can only sit on a field that holds an id, and only to its own kind; a stray referenceTo or a foreign target is refused", () => {
    const f = (o: Record<string, unknown>) => ({ eventName: "E", fields: [...DEFAULT_CONFIG.filter((x) => x.key !== "name"), { key: "name", label: "N", type: "text", required: true, group: "Basics", ...o }] });
    expect(eventFormConfigSchema.safeParse(f({ type: "reference", referenceTo: "show" })).success).toBe(false); // name is not a link field
    expect(eventFormConfigSchema.safeParse(f({ referenceTo: "show" })).success).toBe(false);
    const wrong = { eventName: "E", fields: DEFAULT_CONFIG.map((x) => (x.key === "partitionId" ? { ...x, referenceTo: "show" } : x)) };
    expect(eventFormConfigSchema.safeParse(wrong).success).toBe(false);
    expect(eventFormConfigSchema.safeParse({ eventName: "E", fields: DEFAULT_CONFIG.map((x) => (x.key === "auditoriumId" ? { ...x, referenceTo: "event-2-room" } : x)) }).success).toBe(false);
  });
  it("a department is tied by its stable id only; an invented one is refused; duplicates are refused", () => {
    expect(eventFormConfigSchema.safeParse({ eventName: "E", fields: DEFAULT_CONFIG.map((x) => (x.key === "props" ? { ...x, departmentId: "stage" } : x)) }).success).toBe(true);
    expect(eventFormConfigSchema.safeParse({ eventName: "E", fields: DEFAULT_CONFIG.map((x) => (x.key === "props" ? { ...x, departmentId: "catering" } : x)) }).success).toBe(false);
    expect(eventFormConfigSchema.safeParse({ eventName: "E", fields: [...DEFAULT_CONFIG, DEFAULT_CONFIG[0]] }).success).toBe(false);
  });
});
