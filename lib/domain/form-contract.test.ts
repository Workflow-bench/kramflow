import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, arrangeFields, isFieldEmpty, missingRequired, typeLabel, alwaysAnswered, type FormFieldConfig } from "@/lib/form-config";
import { CATALOG_KEYS, ackReset, ackSaveCustom, baselineOf, changesBetween, duplicateLabels, parseFormRead, parseStoredDefinition, sameFields, validateFields, type Baseline } from "@/lib/domain/form-contract";
import { eventFormConfigSchema, eventFormConfigFor } from "@/lib/validation/form-config";

const std = () => JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as FormFieldConfig[];
const edit = (key: string, patch: Record<string, unknown>) => std().map((f) => (f.key === key ? { ...f, ...patch } : f));
const msgs = (x: unknown, o?: Parameters<typeof validateFields>[1]) => validateFields(x, o).map((p) => p.message).join(" | ");
const E = "11111111-1111-1111-1111-111111111111";
const row = (extra: Record<string, unknown>) => ({ ok: true, event: { id: E, name: "Gala", ...extra } });
const custom = (fields: FormFieldConfig[], v = 1, rev = "r1") => ({ eventName: "Gala", fields, definitionVersion: v, definitionRevision: rev });

describe("Settings 05 contract: which definitions may exist (F05)", () => {
  it("the standard fields are valid, and every standard key is a storable cue field", () => {
    expect(validateFields(std())).toEqual([]);
    expect(CATALOG_KEYS).toEqual(DEFAULT_CONFIG.map((f) => f.key));
  });
  it("a made-up key (one the cue has no storage for) is refused, so no value is accepted and then silently dropped", () => {
    expect(msgs([...std(), { key: "unpersistedField", label: "Invisible data", type: "text", required: true, group: "Basics" }])).toMatch(/not a cue field the cue form can store/);
    expect(eventFormConfigSchema.safeParse({ eventName: "Spring Gala", fields: [{ key: "unpersistedField", label: "Invisible data", type: "text", required: true, group: "Basics" }] }).success).toBe(false);
  });
  it("the essential fields must stay, with their genuine requiredness", () => {
    expect(msgs(std().filter((f) => f.key !== "sessionId"))).toMatch(/sessionId field is essential/);
    expect(msgs(edit("name", { required: false }))).toMatch(/always required/);
    expect(msgs(edit("type", { required: false }))).toMatch(/always required/);
  });
  it("keys cannot repeat, types cannot change, labels are 1-60 characters, enums are checked", () => {
    expect(msgs([...std(), std()[4]])).toMatch(/more than once/);
    expect(msgs(edit("description", { type: "number" }))).toMatch(/type cannot be changed/);
    expect(msgs(edit("description", { label: "   " }))).toMatch(/needs a label/);
    expect(msgs(edit("description", { label: "x".repeat(61) }))).toMatch(/60 characters/);
    expect(msgs(edit("description", { label: "x".repeat(60) }))).toBe("");
    expect(msgs(edit("description", { group: "Elsewhere" }))).toMatch(/unknown group/);
    expect(msgs(edit("description", { departmentId: "catering" }))).toMatch(/unknown department/);
    expect(msgs(edit("description", { required: "yes" }))).toMatch(/says whether it is required/);
    expect(msgs(edit("description", { surprise: 1 }))).toMatch(/does not support \(surprise\)/);
  });
  it("references stay on their own kind; a stray referenceTo or option list is refused", () => {
    expect(msgs(edit("partitionId", { referenceTo: "show" }))).toMatch(/own show, section or auditorium/);
    expect(msgs(edit("description", { referenceTo: "show" }))).toMatch(/Only a reference field/);
    expect(msgs(edit("description", { options: [{ value: "a", label: "A" }] }))).toMatch(/Only a choice field has choices/);
  });
  it("a choice field keeps exactly the choices the cue stores; only labels may change", () => {
    const opts = (o: unknown) => edit("status", { options: o });
    expect(msgs(opts([{ value: "confirmed", label: "OK" }, { value: "draft", label: "Draft" }, { value: "cut", label: "Cut" }, { value: "tbd", label: "TBD" }]))).toBe("");
    expect(msgs(opts([{ value: "confirmed", label: "OK" }]))).toMatch(/exactly the choices/);
    expect(msgs(opts([{ value: "confirmed", label: "OK" }, { value: "draft", label: "D" }, { value: "cut", label: "C" }, { value: "tbd", label: "T" }, { value: "invented", label: "X" }]))).toMatch(/exactly the choices/);
    expect(msgs(opts([]))).toMatch(/keeps its choices/);
    expect(msgs(opts([{ value: "confirmed", label: "A" }, { value: "confirmed", label: "B" }, { value: "cut", label: "C" }, { value: "tbd", label: "T" }]))).toMatch(/appears twice/);
  });
  it("visibility rules: only on optional fields, pointing at a text or choice field of this form, with a choice that exists", () => {
    const rule = (key: string, r: unknown) => msgs(edit(key, { visibleIf: r }));
    expect(rule("cameraAngle", { field: "videoSidescreen", equals: "live_feed" })).toBe("");
    expect(rule("cameraAngle", { field: "videoSidescreen", equals: "hologram" })).toMatch(/choice the other field does not have/);
    expect(rule("cameraAngle", { field: "audioMics", equals: "true" })).toMatch(/text or choice field/);
    expect(rule("cameraAngle", { field: "nothing", equals: "x" })).toMatch(/not in this form/);
    expect(rule("cameraAngle", { field: "cameraAngle", equals: "x" })).toMatch(/not in this form/);
    expect(rule("name", { field: "type", equals: "item" })).toMatch(/always shown/);
    expect(rule("cameraAngle", { field: "type", equals: 3 })).toMatch(/not supported/);
  });
  it("a legacy plain choice list on a reference key is explicitly readable and re-savable unchanged, but only when it was already stored that way", () => {
    const legacy = edit("partitionId", { type: "select", referenceTo: undefined, options: [{ value: "x", label: "X" }] });
    expect(msgs(legacy)).toMatch(/type cannot be changed/);
    expect(msgs(legacy, { legacySelects: new Set(["partitionId"]) })).toBe("");
    const p = parseStoredDefinition(custom(legacy as FormFieldConfig[]));
    expect(p.ok && p.def.legacy).toEqual(["partitionId"]);
    expect(eventFormConfigFor(new Set(["partitionId"])).safeParse({ eventName: "G", fields: legacy }).success).toBe(true);
    expect(eventFormConfigSchema.safeParse({ eventName: "G", fields: legacy }).success).toBe(false);
  });
});

describe("Settings 05 contract: what a read must prove (F01)", () => {
  it("only an explicit, present null is the standard fields", () => {
    expect(parseFormRead(row({ form_config: null }), E).kind).toBe("standard");
  });
  it("an absent form_config is incomplete, not the standard fields", () => {
    expect(parseFormRead(row({}), E)).toMatchObject({ kind: "incomplete" });
    expect(parseFormRead({ ok: true }, E)).toMatchObject({ kind: "incomplete" });
    expect(parseFormRead({ ok: false, event: { id: E, name: "G", form_config: null } }, E)).toMatchObject({ kind: "incomplete" });
    expect(parseFormRead(null, E)).toMatchObject({ kind: "incomplete" });
    expect(parseFormRead({ ok: true, event: { id: E, form_config: null } }, E)).toMatchObject({ kind: "incomplete" }); // no event name
    expect(parseFormRead({ ok: true, event: { id: E, name: "G", form_config: undefined } }, E)).toMatchObject({ kind: "incomplete" });
  });
  it("another event's answer is never accepted", () => {
    expect(parseFormRead(row({ form_config: null }), "22222222-2222-2222-2222-222222222222")).toMatchObject({ kind: "incomplete" });
  });
  it("a valid custom definition reads with its version and revision; a legacy one has revision null", () => {
    const r = parseFormRead(row({ form_config: custom(edit("name", { label: "Show cue" }), 3, "abc") }), E);
    expect(r.kind === "custom" && [r.def.version, r.def.revision]).toEqual([3, "abc"]);
    const legacy = parseFormRead(row({ form_config: { eventName: "Gala", fields: std() } }), E);
    expect(legacy.kind === "custom" && [legacy.def.version, legacy.def.revision]).toEqual([null, null]);
  });
  it("malformed stored data is invalid (recoverable), never certified defaults", () => {
    for (const bad of [{ eventName: "G", fields: [] }, { eventName: "", fields: std() }, { fields: std() }, "text", [], custom(std(), 0), custom(std(), 1.5), { ...custom(std()), definitionRevision: "" }, { eventName: "G", fields: [{ key: "unpersistedField", label: "x", type: "text", required: true, group: "Basics" }] }]) {
      expect(parseFormRead(row({ form_config: bad }), E).kind).toBe("invalid");
    }
    const inv = parseFormRead(row({ form_config: { ...custom(std(), 2, "keep-me"), eventName: "" } }), E);
    expect(inv.kind === "invalid" && inv.revision).toBe("keep-me"); // the revision survives so an owner can recover
  });
});

describe("Settings 05 contract: what a save answer must prove (F03)", () => {
  const baseStd = baselineOf(parseFormRead(row({ form_config: null }), E))!;
  const sent = { eventName: "Gala", fields: edit("name", { label: "Show cue label" }) };
  it("an ok:true answer with form_config:null does NOT confirm a custom save", () => {
    expect(ackSaveCustom(row({ form_config: null }), E, sent, baseStd).ok).toBe(false);
    expect(ackSaveCustom({ ok: true }, E, sent, baseStd).ok).toBe(false);
    expect(ackSaveCustom({ ok: true, event: { form_config: null } }, E, sent, baseStd).ok).toBe(false);
  });
  it("the answer must be this event, the requested content, the expected next version and a new revision", () => {
    expect(ackSaveCustom(row({ form_config: custom(sent.fields, 1, "new") }), E, sent, baseStd).ok).toBe(true);
    expect(ackSaveCustom({ ok: true, event: { id: "other", name: "G", form_config: custom(sent.fields, 1, "new") } }, E, sent, baseStd).ok).toBe(false);
    expect(ackSaveCustom(row({ form_config: custom(sent.fields, 2, "new") }), E, sent, baseStd).ok).toBe(false); // wrong version from standard
    expect(ackSaveCustom(row({ form_config: custom(edit("name", { label: "Other" }), 1, "new") }), E, sent, baseStd).ok).toBe(false); // other content
    expect(ackSaveCustom(row({ form_config: { ...custom(sent.fields, 1, "new"), eventName: "Else" } }), E, sent, baseStd).ok).toBe(false);
    const from: Baseline = { kind: "custom", eventName: "Gala", fields: std(), version: 3, revision: "old" };
    expect(ackSaveCustom(row({ form_config: custom(sent.fields, 4, "new") }), E, sent, from).ok).toBe(true);
    expect(ackSaveCustom(row({ form_config: custom(sent.fields, 3, "new") }), E, sent, from).ok).toBe(false); // no new version
    expect(ackSaveCustom(row({ form_config: custom(sent.fields, 4, "old") }), E, sent, from).ok).toBe(false); // same revision = nothing was written by this request
    const legacy: Baseline = { kind: "custom", eventName: "Gala", fields: std(), version: null, revision: null };
    expect(ackSaveCustom(row({ form_config: custom(sent.fields, 2, "new") }), E, sent, legacy).ok).toBe(true); // an unnumbered definition counts as version 1
  });
  it("a reset is proved only by an explicit present null for this event", () => {
    expect(ackReset(row({ form_config: null }), E).ok).toBe(true);
    expect(ackReset(row({}), E).ok).toBe(false);
    expect(ackReset(row({ form_config: custom(std()) }), E).ok).toBe(false);
    expect(ackReset({ ok: true, event: { id: E, name: "G", form_config: null } }, "x").ok).toBe(false);
  });
});

describe("Settings 05 contract: words, duplicates, sameness", () => {
  it("changes are described per field in plain language, never property names", () => {
    const d = edit("presenter", { label: "Speaker", group: "Timing", required: true, departmentId: "audio" });
    const c = changesBetween(DEFAULT_CONFIG, d, (f) => f.label);
    expect(c).toHaveLength(1);
    expect(c[0].lines).toEqual(["Label: “Presenter” becomes “Speaker”.", "Group: Presenter becomes Timing.", "Department note: none becomes Audio.", "Becomes required."]);
    expect(c[0].lines.join(" ")).not.toMatch(/departmentId|true|false/);
    expect(changesBetween(DEFAULT_CONFIG, std(), (f) => f.key)).toEqual([]);
  });
  it("duplicate display labels are found by label (case-insensitive) while keys stay distinct", () => {
    const d = duplicateLabels(edit("presenterContact", { label: " presenter " }));
    expect([...d.values()]).toEqual([["presenter", "presenterContact"]]);
  });
  it("type words are human; sameFields ignores label whitespace but nothing else", () => {
    expect(typeLabel({ key: "auditoriumId", type: "reference", referenceTo: "auditorium" })).toMatch(/auditoriums/);
    expect(typeLabel({ key: "audioMics", type: "checkbox" })).toBe("Yes or no");
    expect(sameFields(std(), edit("name", { label: "Item name " }))).toBe(true);
    expect(sameFields(std(), edit("name", { label: "Other" }))).toBe(false);
    expect(sameFields(std(), edit("presenter", { required: true }))).toBe(false);
  });
});

describe("Settings 05: required semantics are explicit (false and zero are answers)", () => {
  const f = (type: FormFieldConfig["type"], required = true): FormFieldConfig => ({ key: "k", label: "K", type, required, group: "Basics" });
  it("text is missing when blank after trimming; false and 0 count as answered", () => {
    expect(isFieldEmpty(f("text"), "   ")).toBe(true);
    expect(isFieldEmpty(f("text"), null)).toBe(true);
    expect(isFieldEmpty(f("text"), "x")).toBe(false);
    expect(isFieldEmpty(f("checkbox"), false)).toBe(false);
    expect(isFieldEmpty(f("checkbox"), undefined)).toBe(false);
    expect(isFieldEmpty(f("duration"), 0)).toBe(false);
    expect(isFieldEmpty(f("number"), 0)).toBe(false);
    expect(isFieldEmpty(f("number"), NaN)).toBe(true);
    expect(isFieldEmpty(f("select"), "")).toBe(true);
  });
  it("a hidden required field never blocks; a visible empty one is named", () => {
    const fields = std().map((x) => (x.key === "cameraAngle" ? { ...x, required: true, visibleIf: { field: "videoSidescreen", equals: "live_feed" } } : x.key === "props" ? { ...x, required: true } : x));
    expect(missingRequired(fields, { name: "n", type: "item", sessionId: "s", status: "confirmed", videoSidescreen: "none" }).map((x) => x.key)).toEqual(["props"]);
    expect(missingRequired(fields, { name: "n", type: "item", sessionId: "s", status: "confirmed", videoSidescreen: "live_feed", props: "x" }).map((x) => x.key)).toEqual(["cameraAngle"]);
  });
  it("fields that always have an answer are marked, so the toggle is locked rather than meaningless", () => {
    expect(["audioMics", "duration", "status", "videoSidescreen", "name", "type", "sessionId"].every((k) => alwaysAnswered(DEFAULT_CONFIG.find((x) => x.key === k)!))).toBe(true);
    expect(alwaysAnswered(DEFAULT_CONFIG.find((x) => x.key === "presenter")!)).toBe(false);
  });
});

describe("Settings 05: the cue form and the preview share ONE arrangement", () => {
  it("group Production moves a field to the Production block; a required field is promoted to the essentials", () => {
    const fields = edit("presenter", { group: "Production" }).map((x) => (x.key === "props" ? { ...x, required: true } : x));
    const a = arrangeFields(fields, {});
    expect(a.production.map((x) => x.key)).toContain("presenter");
    expect(a.essential.map((x) => x.key)).not.toContain("presenter");
    expect(a.production.map((x) => x.key)).toContain("props"); // Production stays Production even when required
    const b = arrangeFields(edit("presenter", { required: true }), {});
    expect(b.essential.map((x) => x.key)).toContain("presenter");
    expect(b.details.map((x) => x.key)).not.toContain("presenter");
  });
  it("a hidden field is in no block", () => {
    const a = arrangeFields(edit("cameraAngle", { visibleIf: { field: "videoSidescreen", equals: "live_feed" } }), { videoSidescreen: "none" });
    expect([...a.essential, ...a.details, ...a.production].map((x) => x.key)).not.toContain("cameraAngle");
  });
});
