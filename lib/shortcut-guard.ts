// KF-056: one rule for every page-level keyboard shortcut. A shortcut may fire only when nobody is typing, no dialog or menu owns the keyboard, no
// modifier makes it a browser or text-editing command, and no input method is composing. Used by Plan and Run; tested against the real element kinds.
const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel", "password", "number", "date", "datetime-local", "time", "month", "week"]);
const EDITING_ROLES = new Set(["textbox", "searchbox", "combobox", "listbox", "spinbutton", "slider", "menu", "menuitem", "option", "grid", "treegrid"]);

export interface KeyLike { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean; defaultPrevented?: boolean; repeat?: boolean }
export interface TargetLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

/** True when the keyboard belongs to the element: any text field, select, contenteditable, editing role, or something inside a dialog or menu. */
export function isEditableTarget(t: TargetLike | null | undefined): boolean {
  if (!t) return false;
  const tag = (t.tagName ?? "").toLowerCase();
  if (tag === "textarea" || tag === "select") return true;
  if (tag === "input") {
    const type = (t.type ?? t.getAttribute?.("type") ?? "text").toLowerCase();
    // Checkboxes, radios and buttons are not text entry: Space/Enter on them is theirs, but letters are free. Text-like inputs are editable.
    return TEXT_INPUT_TYPES.has(type);
  }
  if (t.isContentEditable) return true;
  const ce = t.getAttribute?.("contenteditable");
  if (ce !== null && ce !== undefined && ce !== "false") return true;
  const role = t.getAttribute?.("role");
  if (role && EDITING_ROLES.has(role)) return true;
  return false;
}

/** True when the target sits inside a modal dialog or an open menu: those own the keyboard until they close. */
export function insideOverlay(t: TargetLike | null | undefined): boolean {
  return Boolean(t?.closest?.('[role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"]'));
}

/** May a page-level shortcut fire for this key event? */
export function shortcutAllowed(e: KeyLike, target: TargetLike | null | undefined, opts: { allowModifiers?: boolean } = {}): boolean {
  if (e.defaultPrevented || e.isComposing || e.key === "Process") return false;
  if (isEditableTarget(target) || insideOverlay(target)) return false;
  if (!opts.allowModifiers && (e.metaKey || e.ctrlKey || e.altKey)) return false;
  return true;
}
