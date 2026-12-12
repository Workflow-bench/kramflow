import { describe, expect, it } from "vitest";
import { mergeFields } from "./field-merge";

const base = { name: "Keynote", duration: 20, presenter: "Asha", remarks: null as string | null };

describe("field-level merge (yours / theirs)", () => {
  it("different fields changed by each person: both survive, nothing conflicts", () => {
    const r = mergeFields(base, { ...base, duration: 25 }, { ...base, presenter: "Ravi" });
    expect(r).toEqual({ ok: true, apply: { duration: 25 }, kept: ["presenter"] });
  });
  it("the same field changed to different values is a conflict with both values, and nothing is applied for it", () => {
    const r = mergeFields(base, { ...base, duration: 25 }, { ...base, duration: 30 });
    expect(r).toEqual({ ok: false, apply: {}, conflicts: [{ field: "duration", yours: 25, theirs: 30 }] });
  });
  it("the same field changed to the SAME value is not a conflict and writes nothing", () => {
    expect(mergeFields(base, { ...base, duration: 25 }, { ...base, duration: 25 })).toEqual({ ok: true, apply: {}, kept: [] });
  });
  it("a person who changed nothing never overwrites the other person's work", () => {
    expect(mergeFields(base, { ...base }, { ...base, name: "Opening keynote" })).toEqual({ ok: true, apply: {}, kept: ["name"] });
  });
  it("one conflicting field blocks reporting success but still lists what could have merged", () => {
    const r = mergeFields(base, { ...base, duration: 25, remarks: "Mic check" }, { ...base, duration: 30 });
    expect(r.ok).toBe(false);
    expect(r.apply).toEqual({ remarks: "Mic check" });
  });
  it("null and missing are the same, and objects compare by value", () => {
    expect(mergeFields({ a: null }, { a: "x" }, {})).toEqual({ ok: true, apply: { a: "x" }, kept: [] });
    expect(mergeFields({ o: { k: 1 } }, { o: { k: 2 } }, { o: { k: 1 } })).toEqual({ ok: true, apply: { o: { k: 2 } }, kept: [] });
  });
});
