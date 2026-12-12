// Identity contract (inventory KF-015, KF-016, KF-020). One place that says what an id IS.
//
// Every record the product names has a UUID chosen once and never reused or derived from anything that
// can change: not its row number, not its name, not its sort position, not its parent's label.
//   cue        programs.id            (stable across reorder, move and re-section)
//   section    partitions.id          (a label is NOT an identity; two sections can share a label)
//   show       sessions.id            (a PLANNED performance; the legacy text slug is kept as an opaque id)
//   run        runs.id                (ONE execution of a show: a rehearsal or the live run)
//   issue      plan_issues.id         (an immutable numbered version)
//   command    commandId              (ONE logical live command, chosen before the first attempt)
// Duplicating a record mints a NEW id and records where it came from (lineage). It never copies the id.
//
// Persons: there is no person entity yet (presenters are free text on the cue; contacts are keyed by the cue).
// A person id contract will be defined with the crew model; until then no code may use a name as an identity.

export type RecordKind = "event" | "show" | "run" | "section" | "cue" | "person" | "issue" | "command" | "attempt" | "acknowledgement";

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_PATTERN.test(v);

export function newRecordId(): string {
  return crypto.randomUUID();
}

export interface Lineage {
  kind: RecordKind;
  /** The id minted for the copy. */
  id: string;
  /** The record it was copied from. Never the same as `id`. */
  sourceId: string;
}

/** Lineage for a duplicate. The new id must be fresh: reusing the source id is refused. */
export function lineageFor(kind: RecordKind, sourceId: string, newId: string = newRecordId()): Lineage {
  if (!isUuid(sourceId)) throw new Error("A duplicate needs the source record's id.");
  if (!isUuid(newId) || newId.toLowerCase() === sourceId.toLowerCase()) throw new Error("A duplicate must have its own new id.");
  return { kind, id: newId.toLowerCase(), sourceId: sourceId.toLowerCase() };
}

/**
 * Never an identity: row position, sort order, name or label. This is a guard for call sites that are about to
 * build a key; it documents what must not be used rather than trying to detect every misuse.
 */
export const NOT_IDENTITY = ["sort_order", "order", "name", "title", "label", "row number", "array index"] as const;
