// The one registry of event destinations. The header, the More list, Settings → Navigation and the command palette all read it,
// so a route has one label, one canonical path, one set of active-match rules and one set of search aliases.
// Pure data and functions: no React, no storage, no network. Icons are chosen by key in components/operator/nav-icons.ts.

export type DestinationId =
  | "plan" | "run" | "displays" | "settings"
  | "readiness" | "script" | "departments" | "brief" | "reports" | "coordinate" | "mycall" | "help"
  | "remote";

export interface Destination {
  id: DestinationId;
  /** The name people see everywhere: link, page heading, trigger, palette. */
  label: string;
  /** Longer explanation (link title, palette hint, Settings preview). */
  description: string;
  /** Canonical path below /e/[eventId]. */
  path: string;
  /** Legacy and alternative names the palette still finds. Never shown as the destination's name. */
  aliases: string[];
  /** One of the four default shortcuts. */
  core: boolean;
  /** Always on the bar: cannot be unpinned (Settings). */
  locked?: boolean;
  /** Opens a separate tab/window instead of replacing this page. */
  external?: boolean;
  /** Can be pinned to the bar. */
  pinnable: boolean;
  /** Always shown as its own labelled link beside the navigation, whatever the pins are, and never listed in More. Remote. */
  persistent?: boolean;
}

// Bar order: the three working destinations, then optional shortcuts in this fixed order, then Settings.
export const DESTINATIONS: readonly Destination[] = [
  { id: "plan", label: "Plan", description: "Plan: the cue sheet", path: "/operator/cue-sheet", aliases: ["cue sheet", "cue-sheet", "cuesheet", "rundown", "schedule"], core: true, pinnable: true },
  { id: "run", label: "Run", description: "Run: the operator console", path: "/operator", aliases: ["console", "operator", "operator console", "live", "go"], core: true, pinnable: true },
  { id: "displays", label: "Displays", description: "Displays and broadcast", path: "/displays", aliases: ["broadcast", "broadcast center", "screens", "outputs"], core: true, pinnable: true },
  { id: "readiness", label: "Readiness", description: "Readiness: what the show needs and who confirmed it", path: "/readiness", aliases: ["call sheet", "confirmations", "prep"], core: false, pinnable: true },
  { id: "script", label: "Script", description: "Script: the plan's cues as a document", path: "/script", aliases: ["document"], core: false, pinnable: true },
  { id: "departments", label: "Departments", description: "Departments: audio, lighting, playback and stage views of the plan", path: "/lens", aliases: ["lens", "audio", "lighting", "playback", "stage"], core: false, pinnable: true },
  { id: "brief", label: "Brief", description: "Brief: handover and executive overview", path: "/brief", aliases: ["handover", "overview", "executive"], core: false, pinnable: true },
  { id: "reports", label: "Reports", description: "Reports: issued versus run, acknowledgements, resource exceptions", path: "/reports", aliases: ["issued", "acknowledgements", "exceptions"], core: false, pinnable: true },
  { id: "coordinate", label: "Coordinate", description: "Coordinate: crew, resources, backstage, comments, tasks and the run record", path: "/records", aliases: ["records", "crew", "tasks", "comments", "resources"], core: false, pinnable: true },
  { id: "mycall", label: "My call", description: "My call: your next call and essentials", path: "/me", aliases: ["me", "my cue", "essentials"], core: false, pinnable: true },
  { id: "help", label: "Help", description: "Help: a runnable example, role introductions, bringing a plan in, rehearsal and honest limits", path: "/help", aliases: ["guide", "docs", "support"], core: false, pinnable: true },
  { id: "settings", label: "Settings", description: "Event settings", path: "/settings", aliases: ["preferences", "event settings", "navigation", "account"], core: true, locked: true, pinnable: true },
  { id: "remote", label: "Remote", description: "Remote: one-handed mobile control (opens in a new tab)", path: "/remote", aliases: ["phone", "mobile", "controller"], core: false, external: true, pinnable: false, persistent: true },
];

const BY_ID = new Map(DESTINATIONS.map((d) => [d.id, d]));
export const destinationById = (id: DestinationId): Destination => BY_ID.get(id)!;
export const isDestinationId = (v: unknown): v is DestinationId => typeof v === "string" && BY_ID.has(v as DestinationId);

/** What a fresh person sees: Plan, Run, Displays, and always Settings. */
export const DEFAULT_PINNED: readonly DestinationId[] = ["plan", "run", "displays", "settings"];
export const PINNABLE: readonly DestinationId[] = DESTINATIONS.filter((d) => d.pinnable).map((d) => d.id);
/** Always beside the navigation, independent of pins, stored preferences and available width: Remote. */
export const PERSISTENT: readonly Destination[] = DESTINATIONS.filter((d) => d.persistent);
/** Pinnable ids in registry order, Settings forced in, unknown/duplicate ids dropped. Bounded by the registry itself. */
export function normalizePinned(ids: readonly unknown[]): DestinationId[] {
  const want = new Set<DestinationId>(["settings"]);
  for (const id of ids) if (isDestinationId(id) && destinationById(id).pinnable) want.add(id);
  return PINNABLE.filter((id) => want.has(id));
}

// ---- Active route -----------------------------------------------------------------------------------------------------------
// Match on whole path segments below the exact /e/[eventId] prefix. Specific rules come before their parents. Query and hash are
// ignored. A path that is not a known destination resolves to null, never silently to Run.
const SEGMENT_RULES: { prefix: string[]; exact?: boolean; id: DestinationId }[] = [
  { prefix: ["operator", "cue-sheet"], id: "plan" }, // issued versions, reports, print and emergency pages are Plan's descendants
  { prefix: ["operator"], exact: true, id: "run" }, // only the console itself is Run
  { prefix: ["readiness"], id: "readiness" }, // includes the call sheet
  { prefix: ["script"], id: "script" },
  { prefix: ["lens"], id: "departments" },
  { prefix: ["brief"], id: "brief" },
  { prefix: ["reports"], id: "reports" },
  { prefix: ["records"], id: "coordinate" },
  { prefix: ["me"], id: "mycall" },
  { prefix: ["help"], id: "help" },
  { prefix: ["displays"], id: "displays" },
  { prefix: ["broadcast"], id: "displays" }, // Broadcast Center is part of "outputs I'm distributing"
  { prefix: ["settings"], id: "settings" },
  { prefix: ["remote"], id: "remote" },
];

export function resolveDestination(pathname: string | null | undefined, eventId: string): DestinationId | null {
  if (!pathname) return null;
  const clean = pathname.split(/[?#]/)[0];
  const parts = clean.split("/").filter(Boolean);
  if (parts[0] !== "e" || parts[1] !== eventId) return null;
  const rest = parts.slice(2);
  for (const rule of SEGMENT_RULES) {
    if (rest.length < rule.prefix.length) continue;
    if (!rule.prefix.every((seg, i) => rest[i] === seg)) continue;
    if (rule.exact && rest.length !== rule.prefix.length) continue;
    return rule.id;
  }
  return null;
}

export const destinationHref = (eventId: string, d: Destination) => `/e/${eventId}${d.path}`;

// ---- Search ------------------------------------------------------------------------------------------------------------------
/** Does a palette query find this destination by its name, description or an alias? */
export function matchesDestination(d: Destination, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return d.label.toLowerCase().includes(q) || d.aliases.some((a) => a.includes(q)) || d.description.toLowerCase().includes(q);
}
