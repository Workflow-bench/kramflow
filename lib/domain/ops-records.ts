// Operational records: one typed, validated shape for the many small coordination objects around a plan (crew availability and offers, resource
// shortages and substitutions, comments, proposals, tasks, exceptions, incidents, technical documents, display registrations ...). Each KIND declares its
// fields, its states and the legal moves between them, who may write it, and who may SEE it. The server enforces all of it (lib/server/ops-records.ts);
// nothing here is client-only. Adding a kind is a data change with tests, not a new subsystem.
import type { Capability } from "@/lib/domain/capabilities";

export type Family = "crew" | "resources" | "backstage" | "collaboration" | "media" | "run" | "templates" | "timing" | "shows";
export type FieldType = "text" | "longtext" | "datetime" | "number" | "select" | "ref" | "bool" | "list";
export interface FieldSpec { label: string; type: FieldType; required?: boolean; max?: number; options?: readonly string[]; help?: string }
/** Who can read a record: everyone in the event; its author and managers only; or the author, managers and the person it is addressed to (`userId` field). */
export type Visibility = "event" | "managers" | "addressee";

export interface KindSpec {
  label: string;
  family: Family;
  fields: Record<string, FieldSpec>;
  /** Ordered. The first is the initial state. Absent = a record without a lifecycle. */
  states?: readonly string[];
  transitions?: Record<string, readonly string[]>;
  /** Moves that can never be undone and so need the person to say why. */
  terminal?: readonly string[];
  write: Capability;
  visibility: Visibility | ((state: string | null, data: Record<string, unknown>) => Visibility);
  /** Short line that explains what this is for, shown in the form. */
  blurb: string;
  /** Written only by a server routine that applies a rule (a notification outcome), never created from the generic records route. */
  systemOnly?: boolean;
}

const T = (label: string, o: Partial<FieldSpec> = {}): FieldSpec => ({ label, type: "text", max: 160, ...o });
const LT = (label: string, o: Partial<FieldSpec> = {}): FieldSpec => ({ label, type: "longtext", max: 2000, ...o });
const DT = (label: string, o: Partial<FieldSpec> = {}): FieldSpec => ({ label, type: "datetime", ...o });
const SEL = (label: string, options: readonly string[], o: Partial<FieldSpec> = {}): FieldSpec => ({ label, type: "select", options, ...o });
const REF = (label: string, o: Partial<FieldSpec> = {}): FieldSpec => ({ label, type: "ref", max: 80, ...o });
const NUM = (label: string, o: Partial<FieldSpec> = {}): FieldSpec => ({ label, type: "number", ...o });

export const KINDS = {
  availability: { label: "Availability", family: "crew", write: "requirements.manage", visibility: "managers", blurb: "When a person can and cannot work. Unknown is not the same as available.",
    fields: { person: T("Person", { required: true }), from: DT("From", { required: true }), to: DT("To", { required: true }), status: SEL("Status", ["available", "unavailable", "tentative"], { required: true }), note: LT("Note", { max: 300 }) } },
  assignment_offer: { label: "Assignment offer", family: "crew", write: "requirements.manage", visibility: (s) => (s === "draft" ? "managers" : "addressee"),
    blurb: "A draft is private to managers. Only an issued offer reaches the person.",
    states: ["draft", "offered", "accepted", "declined", "expired", "withdrawn", "confirmed", "cancelled", "no_show"],
    transitions: { draft: ["offered", "withdrawn"], offered: ["accepted", "declined", "expired", "withdrawn"], accepted: ["confirmed", "cancelled", "withdrawn"], confirmed: ["cancelled", "no_show"], declined: [], expired: ["offered"], withdrawn: [], cancelled: [], no_show: [] },
    terminal: ["cancelled", "no_show", "declined"],
    fields: { person: T("Person", { required: true }), userId: REF("Account (optional)"), role: T("Role", { required: true }), requirementId: REF("Requirement"), startsAt: DT("Starts"), endsAt: DT("Ends"), deadline: DT("Reply by"), note: LT("Note", { max: 500 }) } },
  credential: { label: "Credential", family: "crew", write: "requirements.manage", visibility: "managers", blurb: "Skills and certificates, with the date they stop being valid.",
    fields: { person: T("Person", { required: true }), name: T("Credential", { required: true }), expiresOn: DT("Valid until"), note: LT("Note", { max: 300 }) } },
  break_plan: { label: "Break", family: "crew", write: "requirements.manage", visibility: "managers", blurb: "Planned rest. Long unbroken stretches are flagged, not forbidden.",
    fields: { person: T("Person", { required: true }), start: DT("Start", { required: true }), end: DT("End", { required: true }), note: LT("Note", { max: 300 }) } },
  resource_item: { label: "Resource", family: "resources", write: "requirements.manage", visibility: "event", blurb: "Counted stock (bulk) or an individual unit (serialized).",
    fields: { label: T("Name", { required: true }), mode: SEL("Tracking", ["bulk", "serialized"], { required: true }), quantity: NUM("Quantity"), serial: T("Serial number", { max: 80 }), accessoryOf: REF("Accessory of"), consumable: { label: "Consumable", type: "bool" } } },
  resource_kit: { label: "Kit", family: "resources", write: "requirements.manage", visibility: "event", blurb: "What the word means here: a case, a bundle, a rental package or a rig. Each is different.",
    fields: { name: T("Name", { required: true }), meaning: SEL("Means", ["case", "bundle", "rental_package", "rig"], { required: true }), contents: { label: "Contents", type: "list", max: 60 } } },
  delivery_milestone: { label: "Delivery milestone", family: "resources", write: "requirements.manage", visibility: "event", blurb: "A date something essential must arrive by.", states: ["pending", "shipped", "delivered", "late"], transitions: { pending: ["shipped", "delivered", "late"], shipped: ["delivered", "late"], late: ["delivered"], delivered: [] },
    fields: { resource: T("What", { required: true }), dueAt: DT("Due", { required: true }), carrier: T("Carrier / source", { max: 80 }), note: LT("Note", { max: 300 }) } },
  maintenance_signal: { label: "Maintenance signal", family: "resources", write: "requirements.manage", visibility: "event", blurb: "A fact about a unit: fine, due for service, or out of service.", states: ["ok", "due", "out_of_service"], transitions: { ok: ["due", "out_of_service"], due: ["ok", "out_of_service"], out_of_service: ["ok", "due"] },
    fields: { resource: T("Unit", { required: true }), note: LT("Note", { max: 300 }) } },
  substitution: { label: "Substitution", family: "resources", write: "requirements.manage", visibility: "event", blurb: "A different item or person proposed in place of the requirement. Reviewed, never silent.", states: ["proposed", "approved", "rejected"], transitions: { proposed: ["approved", "rejected"], approved: [], rejected: [] }, terminal: ["approved", "rejected"],
    fields: { requirementId: REF("Requirement", { required: true }), original: T("Original", { required: true }), substitute: T("Substitute", { required: true }), reason: LT("Why", { required: true, max: 500 }) } },
  resolution_option: { label: "Resolution option", family: "resources", write: "requirements.manage", visibility: "event", blurb: "A bounded way out of a shortage. The decision is made by a person.", states: ["proposed", "chosen", "dismissed"], transitions: { proposed: ["chosen", "dismissed"], chosen: [], dismissed: [] }, terminal: ["chosen", "dismissed"],
    fields: { requirementId: REF("Shortage", { required: true }), option: T("Option", { required: true }), cost: T("Cost or effect", { max: 200 }), cueIds: { label: "Affected cues", type: "list", max: 80 } } },
  stage_clear: { label: "Stage-clear dependency", family: "backstage", write: "requirements.manage", visibility: "event", blurb: "What must be cleared before the next cue can start.", states: ["pending", "cleared", "blocked"], transitions: { pending: ["cleared", "blocked"], blocked: ["cleared", "pending"], cleared: ["pending"] },
    fields: { fromCue: REF("After cue", { required: true }), toCue: REF("Before cue", { required: true }), what: T("What must be clear", { required: true }), turnaroundMinutes: NUM("Turnaround (min)") } },
  prep_checklist: { label: "Prep checklist", family: "backstage", write: "requirements.manage", visibility: "event", blurb: "What a role checks before their cue. Ticking is a statement, not a readiness approval.",
    fields: { role: T("Role", { required: true }), cueId: REF("Cue"), items: { label: "Items", type: "list", required: true, max: 120 } } },
  proposal: { label: "Proposal", family: "collaboration", write: "readiness.assert", visibility: "event", blurb: "Feedback as a proposed change. It changes nothing until an editor accepts it.", states: ["open", "accepted", "rejected", "withdrawn"], transitions: { open: ["accepted", "rejected", "withdrawn"], accepted: [], rejected: [], withdrawn: [] }, terminal: ["accepted", "rejected"],
    fields: { cueId: REF("Cue", { required: true }), field: T("Field", { required: true, max: 60 }), proposed: LT("Proposed value", { required: true, max: 1000 }), reason: LT("Why", { max: 500 }), was: LT("Value when proposed", { max: 1000 }), cueVersion: NUM("Cue version when proposed") } },
  comment: { label: "Comment", family: "collaboration", write: "readiness.assert", visibility: "event", blurb: "Discussion attached to the thing it is about.", states: ["open", "resolved"], transitions: { open: ["resolved"], resolved: ["open"] },
    fields: { targetKind: SEL("About", ["cue", "show", "requirement", "record"], { required: true }), targetId: REF("Target", { required: true }), body: LT("Comment", { required: true, max: 1500 }), parentId: REF("Reply to") } },
  task: { label: "Task", family: "collaboration", write: "readiness.assert", visibility: "event", blurb: "Work tied to a cue, requirement or show, with an owner.", states: ["open", "doing", "blocked", "done"], transitions: { open: ["doing", "blocked", "done"], doing: ["blocked", "done", "open"], blocked: ["open", "doing"], done: ["open"] },
    fields: { title: T("Task", { required: true }), targetKind: SEL("About", ["cue", "show", "requirement", "record"]), targetId: REF("Target"), owner: T("Owner"), ownerUserId: REF("Owner account"), dueAt: DT("Due") } },
  exception: { label: "Operational exception", family: "run", write: "readiness.assert", visibility: "event", blurb: "Something that went off plan. It stays open until someone closes it with a reason.", states: ["open", "accepted", "closed"], transitions: { open: ["accepted", "closed"], accepted: ["closed"], closed: [] }, terminal: ["closed"],
    fields: { summary: T("What happened", { required: true, max: 240 }), cueId: REF("Cue"), requirementId: REF("Requirement"), owner: T("Owner"), closeReason: LT("Closing reason", { max: 500 }) } },
  incident: { label: "Incident", family: "run", write: "live.call", visibility: "event", blurb: "A note made in the moment, in the context of the show and cue, with an owner, evidence and how it was resolved. It never rewrites what the live controls recorded.",
    states: ["open", "resolved"], transitions: { open: ["resolved"], resolved: [] }, terminal: ["resolved"],
    fields: { summary: T("What happened", { required: true, max: 240 }), at: DT("When", { required: true }), cueId: REF("Cue"), showId: REF("Show"), runId: REF("Run (record id)"), severity: SEL("Severity", ["note", "minor", "major", "stop"], { required: true }), detail: LT("Detail", { max: 1500 }), owner: T("Owner", { max: 80 }), ownerUserId: REF("Owner account"), evidence: { label: "Evidence (links or references, one per line)", type: "list", max: 200 }, resolution: LT("How it was resolved", { max: 1000 }) } },
  tech_doc: { label: "Technical document", family: "media", write: "requirements.manage", visibility: (_s, d) => (d.sensitive === true ? "managers" : "event"), blurb: "A stored reference to a drawing, rider, input list or plot. The file stays where it is stored; sensitive ones are visible to managers only.", states: ["draft", "approved", "superseded"], transitions: { draft: ["approved"], approved: ["superseded"], superseded: [] }, terminal: ["superseded"],
    fields: { title: T("Title", { required: true }), version: T("Version", { required: true, max: 40 }), url: T("Link", { max: 500 }), accessible: SEL("Can people open the link?", ["unchecked", "yes", "no"]), checkedAt: DT("Checked on"), supersedes: REF("Replaces"), sensitive: { label: "Sensitive", type: "bool" }, retainUntil: DT("Keep until"), requiresAck: { label: "Needs acknowledging by", type: "list", max: 60 } } },
  doc_ack: { label: "Document acknowledgement", family: "media", write: "ack.give", visibility: "event", systemOnly: true, blurb: "Someone saying they have seen this version of a document.",
    fields: { docId: REF("Document", { required: true }), version: T("Version", { required: true, max: 40 }), userId: REF("Account", { required: true }), label: T("Who", { required: true }) } },
  media_tech: { label: "Media technical details", family: "media", write: "requirements.manage", visibility: "event", blurb: "What a media file needs to play: format, where it plays, whether it has been loaded and tested, and the approved backup.",
    fields: { assetId: REF("Media file", { required: true }), format: T("Required format", { max: 80 }), destination: SEL("Plays on", ["main_screen", "side_screen", "confidence_monitor", "stream", "audio_desk", "other"], { required: true }), preload: SEL("State", ["not_loaded", "loaded", "tested"], { required: true }), testedAt: DT("Tested on"), backupAssetId: REF("Approved backup"), inPoint: T("In point", { max: 20 }), outPoint: T("Out point", { max: 20 }) } },
  script_block: { label: "Script block", family: "media", write: "plan.edit", visibility: (_s, d) => (d.blockKind === "operator_private" ? "managers" : "event"), blurb: "Words and instructions on a cue, typed so spoken words, technical instructions and private operator notes never blur together.",
    fields: { cueId: REF("Cue", { required: true }), blockKind: SEL("Kind", ["spoken", "technical", "operator_private"], { required: true }), text: LT("Text", { required: true, max: 2000 }), position: NUM("Position") } },
  department_label: { label: "Department name", family: "media", write: "plan.edit", visibility: "event", blurb: "What this event calls a department, and the order it is shown in. The department itself (its identity and permissions) does not change.",
    fields: { department: SEL("Department", ["audio", "lighting", "playback", "stage"], { required: true }), label: T("Name here", { required: true, max: 40 }), sortOrder: NUM("Order") } },
  display_register: { label: "Display", family: "media", write: "plan.edit", visibility: "event", blurb: "A named screen and where it is. Retiring one is deliberate.", states: ["active", "retired"], transitions: { active: ["retired"], retired: ["active"] },
    fields: { name: T("Name", { required: true, max: 80 }), location: T("Location", { max: 120 }), screenType: SEL("Shows", ["general", "av", "green-room", "presenter", "prompter"], { required: true }), reassignedTo: REF("Now used as") } },
  notification: { label: "Notification", family: "collaboration", write: "plan.edit", visibility: "addressee", systemOnly: true, blurb: "An in-app message about a change. It records what happened to it; it never claims anyone read or heard it.",
    states: ["delivered", "held", "not_deliverable", "read"], transitions: { delivered: ["read"], held: ["delivered", "read"], not_deliverable: [], read: [] },
    fields: { userId: REF("To (account)"), label: T("To", { required: true }), title: T("Subject", { required: true, max: 120 }), body: LT("Message", { max: 600 }), priority: SEL("Priority", ["low", "normal", "urgent"], { required: true }), cueIds: { label: "Cues", type: "list", max: 80 }, reason: T("Outcome", { max: 240 }), releaseAt: DT("Release at") } },
  show_info: { label: "Show details", family: "shows", write: "plan.edit", visibility: "event", blurb: "What kind of show this is (main, repeat performance, breakout), where it happens, who owns it and which clock it follows. Explicit, so a repeat is never mistaken for a copy.",
    fields: { showId: REF("Show", { required: true }), kind: SEL("Kind", ["main", "repeat", "breakout"], { required: true }), room: T("Stage or room", { max: 80 }), repeatOf: REF("Repeat of (show)"), owner: T("Owner", { required: true, max: 80 }), timingScope: SEL("Timing", ["own_clock", "follows_main"], { required: true }), note: LT("Note", { max: 300 }) } },
  timing_rule: { label: "Timing role", family: "timing", write: "plan.edit", visibility: "event", blurb: "How a cue counts toward the plan's timing (on air, pre-show, optional, off air, part of another cue, parallel). It describes the plan; it never moves a start time or touches Go.",
    fields: { cueId: REF("Cue", { required: true }), role: SEL("Counts as", ["on_air", "pre_show", "optional", "off_air"], { required: true }), parallelGroup: T("Parallel group", { max: 60 }), parentCueId: REF("Part of cue"), minMinutes: NUM("Shortest (min)"), maxMinutes: NUM("Longest (min)"), granularity: SEL("Row means", ["scene", "cue", "beat"]) } },
  rehearsal_note: { label: "Rehearsal note", family: "run", write: "readiness.assert", visibility: "event", blurb: "A note from rehearsal, kept on the cue it is about.", states: ["open", "resolved"], transitions: { open: ["resolved"], resolved: ["open"] },
    fields: { cueId: REF("Cue", { required: true }), kind: SEL("About", ["timing", "tech", "blocking", "script", "other"], { required: true }), note: LT("Note", { required: true, max: 1000 }), minutesOver: NUM("Ran over by (min)") } },
  template: { label: "Template", family: "templates", write: "plan.edit", visibility: "event", blurb: "A reusable starting point. Each saved change is a new numbered version.", states: ["draft", "published", "retired"], transitions: { draft: ["published"], published: ["retired"], retired: [] },
    fields: { name: T("Name", { required: true }), version: NUM("Version"), notes: LT("What it is for", { max: 500 }), sourceShowId: REF("Made from") } },
} as const satisfies Record<string, KindSpec>;

export type Kind = keyof typeof KINDS;
export const KIND_IDS = Object.keys(KINDS) as Kind[];
export const isKind = (k: unknown): k is Kind => typeof k === "string" && Object.hasOwn(KINDS, k);
const spec = (k: Kind): KindSpec => KINDS[k] as KindSpec;

export interface OpsRecord { id: string; eventId: string; kind: Kind; scopeKind: string | null; scopeId: string | null; data: Record<string, unknown>; state: string | null; version: number; createdBy: string | null; createdByName: string | null; createdAt: string; updatedAt: string; removedAt: string | null }

const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;
export const MAX_DATA_BYTES = 8000;

/** Validate and normalise the fields of a record. Unknown fields are refused, not dropped silently. */
export function validateData(kind: Kind, input: unknown): { ok: true; data: Record<string, unknown> } | { ok: false; errors: Record<string, string> } {
  const s = spec(kind);
  const errors: Record<string, string> = {};
  const o = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
  if (!o) return { ok: false, errors: { _: "Send the fields as an object." } };
  for (const k of Object.keys(o)) if (!Object.hasOwn(s.fields, k)) errors[k] = "Not a field of this kind.";
  const data: Record<string, unknown> = {};
  for (const [key, f] of Object.entries(s.fields)) {
    const v = o[key];
    const empty = v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
    if (empty) { if (f.required) errors[key] = `${f.label} is required.`; continue; }
    switch (f.type) {
      case "text": case "longtext": case "ref":
        if (typeof v !== "string") { errors[key] = `${f.label} must be text.`; break; }
        if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) { errors[key] = `${f.label} can't contain control characters.`; break; }
        if (v.trim().length > (f.max ?? 160)) { errors[key] = `${f.label} is at most ${f.max ?? 160} characters.`; break; }
        data[key] = v.trim();
        break;
      case "datetime":
        if (typeof v !== "string" || !ISO.test(v) || Number.isNaN(Date.parse(v))) errors[key] = `${f.label} must be a date and time.`;
        else data[key] = v;
        break;
      case "number":
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1_000_000) errors[key] = `${f.label} must be a number from 0 to 1,000,000.`;
        else data[key] = v;
        break;
      case "bool":
        if (typeof v !== "boolean") errors[key] = `${f.label} must be yes or no.`; else data[key] = v;
        break;
      case "select":
        if (typeof v !== "string" || !f.options?.includes(v)) errors[key] = `${f.label} must be one of: ${f.options?.join(", ")}.`; else data[key] = v;
        break;
      case "list":
        if (!Array.isArray(v) || v.length > 50 || v.some((x) => typeof x !== "string" || x.trim() === "" || x.length > (f.max ?? 80))) errors[key] = `${f.label} must be up to 50 short items.`;
        else data[key] = v.map((x) => (x as string).trim());
        break;
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (JSON.stringify(data).length > MAX_DATA_BYTES) return { ok: false, errors: { _: "That record is too large." } };
  const cross = validateWhole(kind, data);
  if (Object.keys(cross).length > 0) return { ok: false, errors: cross };
  // Ranges: a record that ends before it starts is wrong whichever kind it is.
  for (const [a, b] of [["from", "to"], ["start", "end"], ["startsAt", "endsAt"]] as const) {
    if (typeof data[a] === "string" && typeof data[b] === "string" && Date.parse(data[b] as string) <= Date.parse(data[a] as string)) return { ok: false, errors: { [b]: "The end must be after the start." } };
  }
  return { ok: true, data };
}

/** Rules that span fields (a serialized unit is one unit; a substitute is not the thing it replaces). Run after the per-field checks pass. */
const CROSS: Partial<Record<Kind, (d: Record<string, unknown>) => Record<string, string>>> = {
  resource_item: (d): Record<string, string> => (d.mode === "serialized" ? { ...(d.serial ? {} : { serial: "A serialized unit needs its serial number." }), ...(d.quantity !== undefined && d.quantity !== 1 ? { quantity: "A serialized unit is one unit." } : {}) } : d.mode === "bulk" ? { ...(d.serial ? { serial: "Counted stock has no serial number." } : {}), ...(typeof d.quantity === "number" && d.quantity >= 1 ? {} : { quantity: "Counted stock needs a quantity of at least 1." }) } : {}),
  substitution: (d): Record<string, string> => (String(d.original ?? "").trim().toLowerCase() === String(d.substitute ?? "").trim().toLowerCase() ? { substitute: "The substitute must be different from the original." } : {}),
  stage_clear: (d): Record<string, string> => (d.fromCue === d.toCue ? { toCue: "A cue can't depend on its own turnaround." } : {}),
  show_info: (d): Record<string, string> => ({
    ...(d.kind === "repeat" && !d.repeatOf ? { repeatOf: "A repeat performance says which show it repeats." } : {}),
    ...(d.kind !== "repeat" && d.repeatOf ? { repeatOf: "Only a repeat performance repeats another show." } : {}),
    ...(d.kind === "breakout" && !d.room ? { room: "A breakout happens somewhere: name the room." } : {}),
    ...(d.repeatOf && d.repeatOf === d.showId ? { repeatOf: "A show can't repeat itself." } : {}),
    ...(d.kind === "main" && d.timingScope === "follows_main" ? { timingScope: "The main show is the clock others follow." } : {}),
  }),
  timing_rule: (d): Record<string, string> => ({ ...(typeof d.minMinutes === "number" && typeof d.maxMinutes === "number" && d.minMinutes > d.maxMinutes ? { maxMinutes: "The longest can't be shorter than the shortest." } : {}), ...(d.parentCueId && d.parentCueId === d.cueId ? { parentCueId: "A cue can't be part of itself." } : {}) }),
  comment: (d): Record<string, string> => (d.parentId && d.parentId === d.targetId ? { parentId: "A comment can't reply to its own target." } : {}),
  resolution_option: (d): Record<string, string> => (Array.isArray(d.cueIds) && d.cueIds.length > 40 ? { cueIds: "List at most 40 affected cues." } : {}),
};
export function validateWhole(kind: Kind, data: Record<string, unknown>): Record<string, string> {
  return CROSS[kind]?.(data) ?? {};
}

/** The cue fields a proposal may name. Presenter contacts are deliberately not here: a proposal can never carry, reveal or change one. */
export const PROPOSABLE_FIELDS: Record<string, string> = { name: "name", presenter: "presenter", description: "description", remarks: "remarks", props: "props", curtains: "curtains", presenter_requirement: "presenter_requirement", camera_angle: "camera_angle", hall_lights: "hall_lights", stage_lights: "stage_lights" };

export const initialState = (kind: Kind): string | null => spec(kind).states?.[0] ?? null;
export function canMove(kind: Kind, from: string | null, to: string): boolean {
  const s = spec(kind);
  if (!s.states || !s.transitions || from === null) return false;
  return (s.transitions[from] ?? []).includes(to);
}
export const needsReason = (kind: Kind, to: string): boolean => spec(kind).terminal?.includes(to) ?? false;
export const visibilityOf = (kind: Kind, state: string | null, data: Record<string, unknown> = {}): Visibility => { const v = spec(kind).visibility; return typeof v === "function" ? v(state, data) : v; };

export interface Viewer { userId: string; /** May manage (requirements.manage or owner). */ manager: boolean }
/** Whether this viewer may read this record. Managers and the author always can; `addressee` records are also visible to the account named in `userId`. */
export function canSee(r: Pick<OpsRecord, "kind" | "state" | "createdBy" | "data">, v: Viewer): boolean {
  const vis = visibilityOf(r.kind, r.state, r.data);
  if (vis === "event") return true;
  if (v.manager || r.createdBy === v.userId) return true;
  return vis === "addressee" && r.data.userId === v.userId;
}
