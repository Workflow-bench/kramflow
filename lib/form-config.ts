// Item 6d's config-driven Add Item form — a lightweight per-event field
// list (not a hardcoded set of JSX sections) that ProgramForm renders from.
// Item 6c ("production fields depend on auditorium/program type") folds
// into this rather than being a separate bespoke system: a field's
// visibility is just a visibleIf condition against another field's value,
// the same mechanism 6d needs anyway.
export interface FormFieldOption {
  value: string;
  label: string;
}

export type FormFieldType = "text" | "textarea" | "number" | "select" | "checkbox" | "color-swatch" | "duration" | "reference";
/** What a reference field points at: always something of THIS event (its shows, sections or auditoriums), chosen from that event's own list, never typed. */
export type ReferenceTarget = "show" | "section" | "auditorium";
/** The only cue fields that hold an id of another thing; each can only be a reference to its own kind of thing. */
export const REFERENCE_KEYS: Record<string, ReferenceTarget> = { sessionId: "show", partitionId: "section", auditoriumId: "auditorium" };

export interface FormFieldConfig {
  // A ProgramInput key (name, presenter, videoSidescreen, ...), or one of
  // the three synthetic keys the form resolves options for dynamically
  // rather than from `options` below: sessionId, partitionId, auditoriumId.
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  options?: FormFieldOption[];
  /** Required when type is "reference". */
  referenceTo?: ReferenceTarget;
  visibleIf?: { field: string; equals: string };
  group: "Basics" | "Presenter" | "Timing" | "Production" | "Remarks";
  /** Stable department id (KF-024); optional. */
  departmentId?: "audio" | "lighting" | "playback" | "stage";
}

export interface EventFormConfig {
  eventName: string;
  fields: FormFieldConfig[];
  /** Increases each time the definitions change; set by the server. */
  definitionVersion?: number;
  /** Set by the server on every save (a fresh id). Absent on a definition saved before revisions existed. */
  definitionRevision?: string;
}

// A handful of fields are genuinely DB-required (see lib/validation/program.ts) —
// no per-event config is allowed to mark these optional, since submission
// would then violate the DB layer's own constraints regardless of what the
// form config says.
export const ALWAYS_REQUIRED_KEYS = new Set(["name", "type", "sessionId"]);

// Reproduces today's exact fixed field set/requiredness — used whenever no
// event has a saved config, so this redesign stays fully backward
// compatible with every event that never opts into a custom one.
export const DEFAULT_CONFIG: FormFieldConfig[] = [
  { key: "name", label: "Item name", type: "text", required: true, group: "Basics" },
  {
    key: "type",
    label: "Type",
    type: "select",
    required: true,
    group: "Basics",
    options: [
      { value: "item", label: "Item" },
      { value: "break", label: "Break" },
    ],
  },
  { key: "sessionId", label: "Session", type: "reference", referenceTo: "show", required: true, group: "Basics" },
  { key: "partitionId", label: "Section", type: "reference", referenceTo: "section", required: false, group: "Basics" },
  { key: "description", label: "Description", type: "text", required: false, group: "Basics" },
  {
    key: "status",
    label: "Status",
    type: "select",
    required: true,
    group: "Basics",
    options: [
      { value: "confirmed", label: "Confirmed" },
      { value: "draft", label: "Draft" },
      { value: "cut", label: "Cut" },
      { value: "tbd", label: "TBD" },
    ],
  },
  { key: "colorTag", label: "Color tag", type: "color-swatch", required: false, group: "Basics" },
  { key: "presenter", label: "Presenter", type: "text", required: false, group: "Presenter" },
  { key: "presenterContact", label: "Contact", type: "text", required: false, group: "Presenter" },
  { key: "presenterRequirement", label: "Requirement", type: "text", required: false, group: "Presenter" },
  { key: "startTime", label: "Start time", type: "text", required: false, group: "Timing" },
  { key: "endTime", label: "End time", type: "text", required: false, group: "Timing" },
  { key: "duration", label: "Duration (min)", type: "duration", required: false, group: "Timing" },
  {
    key: "videoSidescreen",
    label: "Sidescreen",
    type: "select",
    required: false,
    group: "Production",
    options: [
      { value: "none", label: "None" },
      { value: "slides", label: "Slides" },
      { value: "live_feed", label: "Live Feed" },
    ],
  },
  { key: "auditoriumId", label: "Auditorium", type: "reference", referenceTo: "auditorium", required: false, group: "Production" },
  { key: "cameraAngle", label: "Camera angle", type: "text", required: false, group: "Production" },
  { key: "hallLights", label: "Hall lights", type: "text", required: false, group: "Production" },
  { key: "stageLights", label: "Stage lights", type: "text", required: false, group: "Production" },
  { key: "props", label: "Props", type: "text", required: false, group: "Production" },
  {
    key: "curtains",
    label: "Curtains",
    type: "select",
    required: false,
    group: "Production",
    options: [
      { value: "open", label: "Open" },
      { value: "closed", label: "Closed" },
    ],
  },
  { key: "audioMics", label: "Mic needed", type: "checkbox", required: false, group: "Production" },
  { key: "audioTrack", label: "Audio track", type: "checkbox", required: false, group: "Production" },
  { key: "backdrop", label: "Backdrop", type: "checkbox", required: false, group: "Production" },
  { key: "videoPptNeeded", label: "PPT needed", type: "checkbox", required: false, group: "Production" },
  { key: "remarks", label: "Remarks", type: "textarea", required: false, group: "Remarks" },
];

export function resolveVisibility(field: FormFieldConfig, values: Record<string, unknown>): boolean {
  if (!field.visibleIf) return true;
  return values[field.visibleIf.field] === field.visibleIf.equals;
}

// ---- shared by the cue form, the Form fields preview and the server (one meaning of "empty", "visible" and "arranged") ----

/** The fields the cue form always shows at the top, in this order (then any other required field). */
export const ESSENTIAL_ORDER = ["name", "type", "sessionId", "partitionId", "status", "duration", "startTime", "endTime"];

/**
 * Is this field missing? Text is missing when blank after trimming. A yes/no field always has an answer (false counts). A number is missing only when it is not a number (zero counts). An option field is missing
 * when nothing is chosen.
 */
export function isFieldEmpty(field: Pick<FormFieldConfig, "type">, value: unknown): boolean {
  if (field.type === "checkbox") return false;
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (typeof value === "number") return Number.isNaN(value);
  return false;
}

/** The required fields that apply to these values: a field its visibility rule hides is never required, and a missing one is named. */
export function missingRequired(fields: readonly FormFieldConfig[], values: Record<string, unknown>): FormFieldConfig[] {
  return fields.filter((f) => resolveVisibility(f, values) && f.required && isFieldEmpty(f, values[f.key]));
}

/** How the cue form lays fields out: this one function is used by the Add/Edit form AND by the Form fields preview, so they cannot disagree. */
export function arrangeFields(configFields: readonly FormFieldConfig[], values: Record<string, unknown>): { essential: FormFieldConfig[]; details: FormFieldConfig[]; production: FormFieldConfig[] } {
  const visible = configFields.filter((f) => resolveVisibility(f, values));
  const isEssential = (f: FormFieldConfig) => ESSENTIAL_ORDER.includes(f.key) || f.required || ALWAYS_REQUIRED_KEYS.has(f.key);
  const essential = visible
    .filter((f) => f.group !== "Production" && isEssential(f))
    .sort((a, b) => {
      const ia = ESSENTIAL_ORDER.indexOf(a.key);
      const ib = ESSENTIAL_ORDER.indexOf(b.key);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  return { essential, details: visible.filter((f) => f.group !== "Production" && !isEssential(f)), production: visible.filter((f) => f.group === "Production") };
}

/** Fields whose answer always exists, so "required" changes nothing for them (a yes/no, a duration that counts zero, and the choices that start on a value). */
export const ALWAYS_ANSWERED_KEYS = new Set(["status", "videoSidescreen", "duration"]);
export const alwaysAnswered = (f: Pick<FormFieldConfig, "key" | "type">) => f.type === "checkbox" || ALWAYS_ANSWERED_KEYS.has(f.key) || ALWAYS_REQUIRED_KEYS.has(f.key);

/** Person-readable type names. */
export function typeLabel(f: Pick<FormFieldConfig, "type" | "referenceTo" | "key">): string {
  switch (f.type) {
    case "text": return "Short text";
    case "textarea": return "Long text";
    case "number": return "Number";
    case "select": return "Choice from a list";
    case "checkbox": return "Yes or no";
    case "color-swatch": return "Colour tag";
    case "duration": return "Minutes";
    case "reference": return f.referenceTo === "show" ? "Choice of this event's shows" : f.referenceTo === "section" ? "Choice of this event's sections" : "Choice of this event's auditoriums";
  }
}
