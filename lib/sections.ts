// Manual sections (inventory KF-019, with KF-078 empty-section implications).
// A section is an ordinary row of the existing `partitions` table: one
// session, many sections, no nesting. Shared by the form, the route and the
// Plan page so the rules live in one place.

import { parseTimeCell } from "@/lib/import/convert";

export const MAX_SECTION_LABEL = 80;
const CONTROL = /[\u0000-\u001F\u007F]/;

export interface SectionInput {
  label: string;
  /** "9:30 AM" label form, or null for no anchor. */
  startTime: string | null;
}

export type SectionCheck = { ok: true; value: SectionInput } | { ok: false; errors: { label?: string; startTime?: string } };

/** Name: trimmed, whitespace collapsed, 1..80 characters, any Unicode, no control characters. Start: optional; never invented. */
export function checkSection(rawLabel: unknown, rawStart: unknown): SectionCheck {
  const errors: { label?: string; startTime?: string } = {};
  const label = typeof rawLabel === "string" ? rawLabel.normalize("NFC").replace(/\s+/g, " ").trim() : "";
  if (label === "") errors.label = "Give the section a name.";
  else if ([...label].length > MAX_SECTION_LABEL) errors.label = `Keep the name to ${MAX_SECTION_LABEL} characters or fewer.`;
  else if (CONTROL.test(label)) errors.label = "The name can't contain control characters.";

  let startTime: string | null = null;
  if (rawStart !== null && rawStart !== undefined && String(rawStart).trim() !== "") {
    const parsed = parseTimeCell(String(rawStart), "strict");
    if (parsed.ok) startTime = parsed.label;
    else errors.startTime = parsed.message;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: { label, startTime } };
}

/** Same name check inside ONE session only (case and accents kept distinct only by NFC + case-folding). */
export function sameSectionName(a: string, b: string): boolean {
  const f = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase();
  return f(a) === f(b);
}

export interface SectionLike {
  id: string;
  label: string;
  sortOrder: number;
}

/** Display order of the sections themselves: by sort order, ties broken by id so the order is never arbitrary. */
export function orderSections<T extends SectionLike>(sections: T[]): T[] {
  return [...sections].sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export type DisplayItem<G> = { kind: "populated"; group: G; populatedIndex: number } | { kind: "empty"; section: SectionLike };

/**
 * Where empty sections go in the Plan list. Populated groups keep the order the
 * cues give them (this never regroups or reorders a cue). An EMPTY section is
 * placed right after the nearest earlier section (by section order) that is
 * already placed; if none is placed yet, right before the first populated
 * section that comes later in section order; if the session has no populated
 * section at all, after everything. Deterministic for any input.
 */
export function placeEmptySections<G extends { partitionId: string | null }>(groups: G[], sections: SectionLike[]): DisplayItem<G>[] {
  const ordered = orderSections(sections);
  const populatedIds = new Set(groups.map((g) => g.partitionId).filter((x): x is string => !!x));
  const out: DisplayItem<G>[] = groups.map((group, populatedIndex) => ({ kind: "populated", group, populatedIndex }));
  const rank = new Map(ordered.map((s, i) => [s.id, i]));
  const empties = ordered.filter((s) => !populatedIds.has(s.id));
  for (const e of empties) {
    const myRank = rank.get(e.id)!;
    const placedBefore = (item: DisplayItem<G>) => {
      const id = item.kind === "populated" ? item.group.partitionId : item.section.id;
      return id !== null && (rank.get(id) ?? Infinity) < myRank;
    };
    let at = -1;
    out.forEach((item, i) => {
      if (placedBefore(item)) at = i; // the last placed item that sorts before this section
    });
    if (at >= 0) {
      out.splice(at + 1, 0, { kind: "empty", section: e });
      continue;
    }
    const firstLater = out.findIndex((item) => {
      const id = item.kind === "populated" ? item.group.partitionId : item.section.id;
      return id !== null && (rank.get(id) ?? -1) > myRank;
    });
    if (firstLater >= 0) out.splice(firstLater, 0, { kind: "empty", section: e });
    else out.push({ kind: "empty", section: e });
  }
  return out;
}

/** Confirmed-but-not-yet-visible sections joined with what the store already has (the store wins; ids are never merged by label). */
export function mergeSections<T extends SectionLike>(stored: T[], extras: T[]): T[] {
  const have = new Set(stored.map((s) => s.id));
  return orderSections([...stored, ...extras.filter((e) => !have.has(e.id))]);
}
