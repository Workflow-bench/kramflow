import { describe, expect, it } from "vitest";
import { isEditableTarget, insideOverlay, shortcutAllowed, type TargetLike } from "./shortcut-guard";

const el = (tagName: string, o: Partial<TargetLike> & { attrs?: Record<string, string>; inOverlay?: boolean } = {}): TargetLike => ({
  tagName, type: o.type, isContentEditable: o.isContentEditable,
  getAttribute: (n) => o.attrs?.[n] ?? null,
  closest: () => (o.inOverlay ? {} : null),
});

describe("shortcut guard (KF-056)", () => {
  it("text fields, textareas, selects, contenteditable and editing roles own the keyboard", () => {
    for (const t of [el("INPUT", { type: "text" }), el("INPUT", { type: "search" }), el("INPUT", { type: "number" }), el("INPUT"), el("TEXTAREA"), el("SELECT"), el("DIV", { isContentEditable: true }), el("DIV", { attrs: { contenteditable: "true" } }), el("DIV", { attrs: { role: "textbox" } }), el("DIV", { attrs: { role: "combobox" } }), el("UL", { attrs: { role: "listbox" } }), el("DIV", { attrs: { role: "spinbutton" } })]) expect(isEditableTarget(t), JSON.stringify(t.tagName)).toBe(true);
  });
  it("buttons, checkboxes, radios, rows and plain text do not", () => {
    for (const t of [el("BUTTON"), el("INPUT", { type: "checkbox" }), el("INPUT", { type: "radio" }), el("INPUT", { type: "button" }), el("DIV"), el("DIV", { attrs: { role: "row" } }), el("DIV", { attrs: { contenteditable: "false" } }), null, undefined]) expect(isEditableTarget(t as TargetLike)).toBe(false);
  });
  it("anything inside a dialog or menu is not free for page shortcuts", () => {
    expect(insideOverlay(el("DIV", { inOverlay: true }))).toBe(true);
    expect(shortcutAllowed({ key: "j" }, el("DIV", { inOverlay: true }))).toBe(false);
  });
  it("a shortcut fires only for a free target with no modifier and no composition", () => {
    expect(shortcutAllowed({ key: "j" }, el("DIV"))).toBe(true);
    expect(shortcutAllowed({ key: "j" }, el("INPUT", { type: "text" }))).toBe(false);
    expect(shortcutAllowed({ key: "j", ctrlKey: true }, el("DIV"))).toBe(false);
    expect(shortcutAllowed({ key: "a", metaKey: true }, el("DIV"), { allowModifiers: true })).toBe(true);
    expect(shortcutAllowed({ key: "j", isComposing: true }, el("DIV"))).toBe(false);
    expect(shortcutAllowed({ key: "Process" }, el("DIV"))).toBe(false);
    expect(shortcutAllowed({ key: "j", defaultPrevented: true }, el("DIV"))).toBe(false);
  });
});
