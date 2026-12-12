import { DEFAULT_CONFIG } from "@/lib/form-config";
import { describe, expect, it } from "vitest";
import { describeDiff, diffDefinitions, isChanged, nextVersion } from "./form-definition";
import type { FormFieldConfig } from "@/lib/form-config";
import { eventFormConfigSchema } from "@/lib/validation/form-config";

const f = (key: string, o: Partial<FormFieldConfig> = {}): FormFieldConfig => ({ key, label: key, type: "text", required: false, group: "Basics", ...o });
describe("form definitions (KF-024)", () => {
  it("describes added, removed and changed fields, including a department id and a type", () => {
    const d = diffDefinitions([f("a"), f("b"), f("c", { required: false })], [f("a"), f("c", { required: true, departmentId: "audio" }), f("d", { type: "number" })]);
    expect(d.added).toEqual(["d"]);
    expect(d.removed).toEqual(["b"]);
    expect(d.changed).toEqual([{ key: "c", what: ["required: false → true", "departmentId: none → audio"] }]);
    expect(describeDiff(d)).toBe("added d; removed b; c (required: false → true; departmentId: none → audio)");
  });
  it("a version goes up only when something changed", () => {
    const same = diffDefinitions([f("a")], [f("a")]);
    expect(isChanged(same)).toBe(false);
    expect(nextVersion(3, same, true)).toBe(3);
    expect(nextVersion(3, diffDefinitions([f("a")], [f("a"), f("b")]), true)).toBe(4);
    expect(nextVersion(undefined, diffDefinitions(null, [f("a")]), false)).toBe(1);
    expect(nextVersion(undefined, same, true)).toBe(1);
  });
  it("the schema accepts only the four stable department ids and an integer version", () => {
    const base = { eventName: "E", fields: DEFAULT_CONFIG };
    const withDept = (d: string) => DEFAULT_CONFIG.map((f) => (f.key === "props" ? { ...f, departmentId: d } : f));
    expect(eventFormConfigSchema.safeParse({ ...base, fields: withDept("audio") }).success).toBe(true);
    expect(eventFormConfigSchema.safeParse({ ...base, fields: withDept("catering") }).success).toBe(false);
    expect(eventFormConfigSchema.safeParse({ ...base, definitionVersion: 1.5 }).success).toBe(false);
  });
});
