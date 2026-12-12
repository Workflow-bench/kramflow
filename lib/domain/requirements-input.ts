// Validation of readiness commands (pure). The server trusts nothing here beyond shape: who the actor is, which plan version and cue
// fingerprint an assertion is made against, and which file version, are all filled in by the server from authoritative data.
import { ASSIGNMENT_MODES, CRITICALITIES, OUTCOMES, REQUIREMENT_KINDS, type AssignmentMode, type Criticality, type Outcome, type RequirementKind, type ScopeLevel } from "@/lib/domain/requirements";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SourceInput {
  system: string | null;
  ref: string | null;
  url: string | null;
  syncedAt: string | null;
  updatedAt: string | null;
  unknown: boolean;
}

/**
 * What the person was LOOKING AT when they pressed the button: the precondition of a statement. The server compares it with what it holds and refuses
 * the statement if any of it changed, so a statement is never attached to a person, roster, file version or requirement the person did not see.
 * It is compared, never trusted: nothing here is stored or used to authorize.
 */
export interface Viewed {
  requirementVersion: number;
  /** The identity of the assignment shown (assignment-bound statements). */
  assignmentIdentity: string | null;
  /** The roster shown (whole-requirement confirmations): assignment id to identity. */
  covers: Record<string, string> | null;
  /** The file version shown (media). */
  assetVersion: number | null;
  /**
   * The plan context shown: for a cue requirement the fingerprint of that cue, for a section requirement the fingerprint of the section (its label and
   * every member cue with what each says). null = not a cue or section requirement. A statement about a cue or section is refused unless this equals
   * what the server reads now, so a dialog opened on an old view can never certify a new membership or new cue content.
   */
  context: string | null;
}

export type Command =
  | { op: "requirement.save"; id: string; expectedVersion: number | null; level: ScopeLevel; scopeId: string | null; kind: RequirementKind; title: string; quantity: number; criticality: Criticality; department: string | null; ownerName: string | null; ownerUserId: string | null; location: string | null; windowStart: string | null; windowEnd: string | null; staleAfterMinutes: number | null; requiredStage: string | null; mediaAssetId: string | null; details: Record<string, string>; source: SourceInput }
  | { op: "requirement.remove"; id: string; expectedVersion: number }
  | { op: "assignment.save"; id: string; expectedVersion: number | null; requirementId: string; label: string; personId: string | null; mode: AssignmentMode; source: SourceInput; callTime: string | null; callLocation: string | null; releaseTime: string | null }
  | { op: "assignment.remove"; id: string; expectedVersion: number }
  | { op: "assert"; id: string; requirementId: string; assignmentId: string | null; stage: string; outcome: Outcome; note: string | null; expiresAt: string | null; viewed: Viewed | null }
  | { op: "call.invite"; assignmentId: string }
  | { op: "call.issue"; assignmentIds: string[] }
  | { op: "call.respond"; assignmentId: string; response: "accepted" | "declined"; /** The version of the call details the person was looking at when they answered. Required: an answer is never applied to a call they did not see. */ callVersion: number }
  | { op: "call.acknowledge"; assignmentId: string; callVersion: number }
  | { op: "person.save"; id: string; expectedVersion: number | null; name: string; department: string | null; userId: string | null; phone: string | null; email: string | null; setContact: boolean }
  | { op: "media.save"; id: string; expectedVersion: number | null; name: string; kind: string; locationUrl: string | null; essential: boolean }
  | { op: "media.replace"; id: string; expectedVersion: number; locationUrl: string | null }
  | { op: "media.review"; id: string; expectedVersion: number; approval: "approved" | "rejected" }
  | { op: "media.access"; id: string; expectedVersion: number; accessible: boolean }
  | { op: "media.cache"; id: string; expectedVersion: number }
  | { op: "essential.save"; key: string; expectedVersion: number | null; body: string; audience: "crew" | "all"; assetId: string | null };

export type Parsed = { ok: true; cmd: Command } | { ok: false; error: string };

export const ESSENTIAL_KEYS = ["access", "parking", "venue_map", "contacts", "call_sheet", "emergency", "support_owner"] as const;
export const MEDIA_KINDS = ["video", "audio", "slides", "image", "document", "other"] as const;

const str = (v: unknown, max: number): string | null | undefined => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  if (t === "") return null;
  return [...t].length > max ? undefined : t;
};
const long = (v: unknown, max: number): string | null | undefined => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (t === "") return null;
  return [...t].length > max ? undefined : t;
};
const iso = (v: unknown): string | null | undefined => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) return undefined;
  return new Date(v).toISOString();
};
const safeUrl = (v: unknown): string | null | undefined => {
  const s = str(v, 500);
  if (s === undefined || s === null) return s;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
};
const int = (v: unknown, min: number, max: number): number | null | undefined => {
  if (v === undefined || v === null) return null;
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined;
};

function parseSource(v: unknown): SourceInput | undefined {
  if (v === undefined || v === null) return { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false };
  if (typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const system = str(o.system, 80), ref = str(o.ref, 200), url = safeUrl(o.url), syncedAt = iso(o.syncedAt), updatedAt = iso(o.updatedAt);
  if (system === undefined || ref === undefined || url === undefined || syncedAt === undefined || updatedAt === undefined) return undefined;
  return { system, ref, url, syncedAt, updatedAt, unknown: o.unknown === true };
}

export function parseCommand(raw: unknown): Parsed {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Send a command." };
  const o = raw as Record<string, unknown>;
  const id = (k: string) => (typeof o[k] === "string" && UUID.test(o[k] as string) ? (o[k] as string) : null);
  const bad = (m: string): Parsed => ({ ok: false, error: m });
  switch (o.op) {
    case "requirement.save": {
      const rid = id("id");
      if (!rid) return bad("A requirement needs an id.");
      const kind = REQUIREMENT_KINDS.find((k) => k === o.kind);
      const level = (["event", "show", "section", "cue"] as const).find((l) => l === o.level);
      const crit = CRITICALITIES.find((c) => c === o.criticality);
      if (!kind) return bad("Choose what kind of requirement this is.");
      if (!level) return bad("Say whether this is for the event, a show, a section or a cue.");
      if (!crit) return bad("Say how critical it is.");
      const title = str(o.title, 160);
      if (!title) return bad("Give the requirement a name (160 characters or fewer).");
      const scopeId = level === "event" ? null : str(o.scopeId, 80);
      if (level !== "event" && !scopeId) return bad("Say which show, section or cue it is for.");
      const quantity = int(o.quantity ?? 1, 1, 500);
      if (quantity === null || quantity === undefined) return bad("Quantity must be a whole number from 1 to 500.");
      const department = str(o.department, 80), ownerName = str(o.ownerName, 120), location = str(o.location, 160), requiredStage = str(o.requiredStage, 40);
      const ownerUserId = o.ownerUserId === undefined || o.ownerUserId === null || o.ownerUserId === "" ? null : typeof o.ownerUserId === "string" && UUID.test(o.ownerUserId) ? o.ownerUserId : undefined;
      const windowStart = iso(o.windowStart), windowEnd = iso(o.windowEnd);
      const stale = int(o.staleAfterMinutes, 5, 60 * 24 * 30);
      const mediaAssetId = o.mediaAssetId === undefined || o.mediaAssetId === null || o.mediaAssetId === "" ? null : typeof o.mediaAssetId === "string" && UUID.test(o.mediaAssetId) ? o.mediaAssetId : undefined;
      if ([department, ownerName, location, requiredStage, ownerUserId, windowStart, windowEnd, stale, mediaAssetId].some((x) => x === undefined)) return bad("One of the fields is not valid.");
      if (windowStart && windowEnd && Date.parse(windowEnd) < Date.parse(windowStart)) return bad("The use window ends before it starts.");
      const details: Record<string, string> = {};
      if (o.details && typeof o.details === "object") {
        for (const [k, v] of Object.entries(o.details as Record<string, unknown>)) {
          if (!/^[a-zA-Z_]{1,40}$/.test(k) || typeof v !== "string" || [...v].length > 200) return bad("A detail is not valid.");
          if (/phone|email|contact|mobile|tel/i.test(k)) return bad("Contact details are kept apart: use the person's record.");
          if (v.trim() !== "") details[k] = v.trim();
        }
      }
      const source = parseSource(o.source);
      if (!source) return bad("The source is not valid.");
      const ev = o.expectedVersion === undefined || o.expectedVersion === null ? null : int(o.expectedVersion, 1, 1e9);
      if (ev === undefined) return bad("expectedVersion must be a whole number.");
      return { ok: true, cmd: { op: "requirement.save", id: rid, expectedVersion: ev, level, scopeId: scopeId ?? null, kind, title, quantity, criticality: crit, department: department ?? null, ownerName: ownerName ?? null, ownerUserId: ownerUserId ?? null, location: location ?? null, windowStart: windowStart ?? null, windowEnd: windowEnd ?? null, staleAfterMinutes: stale ?? null, requiredStage: requiredStage ?? null, mediaAssetId: mediaAssetId ?? null, details, source } };
    }
    case "requirement.remove":
    case "assignment.remove": {
      const rid = id("id");
      const ev = int(o.expectedVersion, 1, 1e9);
      if (!rid || ev === null || ev === undefined) return bad("Send the id and the version you are looking at.");
      return { ok: true, cmd: { op: o.op, id: rid, expectedVersion: ev } as Command };
    }
    case "assignment.save": {
      const aid = id("id"), rid = id("requirementId");
      if (!aid || !rid) return bad("An assignment needs its id and the requirement it fills.");
      const label = str(o.label, 160);
      if (!label) return bad("Say who or what fills it.");
      const mode = ASSIGNMENT_MODES.find((m) => m === o.mode);
      if (!mode) return bad("Choose internal, manual or external.");
      const personId = o.personId === undefined || o.personId === null || o.personId === "" ? null : typeof o.personId === "string" && UUID.test(o.personId) ? o.personId : undefined;
      const callTime = iso(o.callTime), releaseTime = iso(o.releaseTime), callLocation = str(o.callLocation, 160);
      if ([personId, callTime, releaseTime, callLocation].some((x) => x === undefined)) return bad("One of the fields is not valid.");
      if (callTime && releaseTime && Date.parse(releaseTime as string) <= Date.parse(callTime as string)) return bad("The release time must be after the call time.");
      const source = parseSource(o.source);
      if (!source) return bad("The source is not valid.");
      const ev = o.expectedVersion === undefined || o.expectedVersion === null ? null : int(o.expectedVersion, 1, 1e9);
      if (ev === undefined) return bad("expectedVersion must be a whole number.");
      return { ok: true, cmd: { op: "assignment.save", id: aid, expectedVersion: ev, requirementId: rid, label, personId: personId ?? null, mode, source, callTime: callTime ?? null, callLocation: callLocation ?? null, releaseTime: releaseTime ?? null } };
    }
    case "assert": {
      const aid = id("id"), rid = id("requirementId");
      if (!aid || !rid) return bad("A statement needs its id and the requirement it is about.");
      const assignmentId = o.assignmentId === undefined || o.assignmentId === null ? null : typeof o.assignmentId === "string" && UUID.test(o.assignmentId) ? o.assignmentId : undefined;
      const outcome = OUTCOMES.find((x) => x === o.outcome);
      const stage = str(o.stage, 40);
      const note = long(o.note, 500);
      const expiresAt = iso(o.expiresAt);
      if (assignmentId === undefined || !outcome || !stage || note === undefined || expiresAt === undefined) return bad("Say which step and what you are stating.");
      let viewed: Viewed | null = null;
      if (o.viewed !== undefined && o.viewed !== null) {
        const v = o.viewed as Record<string, unknown>;
        const rv = typeof v === "object" ? int(v.requirementVersion, 1, 1e9) : undefined;
        const ident = v.assignmentIdentity === undefined || v.assignmentIdentity === null ? null : typeof v.assignmentIdentity === "string" && v.assignmentIdentity.length <= 40 ? v.assignmentIdentity : undefined;
        const av = v.assetVersion === undefined || v.assetVersion === null ? null : int(v.assetVersion, 1, 1e9);
        let covers: Record<string, string> | null = null;
        if (v.covers !== undefined && v.covers !== null) {
          const entries = typeof v.covers === "object" && !Array.isArray(v.covers) ? Object.entries(v.covers as Record<string, unknown>) : null;
          if (!entries || entries.length > 200 || !entries.every(([k, x]) => UUID.test(k) && typeof x === "string" && x.length <= 40)) return bad("What you were looking at is not valid.");
          covers = Object.fromEntries(entries as [string, string][]);
        }
        const context = v.context === undefined || v.context === null ? null : typeof v.context === "string" && /^[0-9a-f]{16}$/.test(v.context) ? v.context : undefined;
        if (rv === null || rv === undefined || ident === undefined || av === undefined || context === undefined) return bad("What you were looking at is not valid.");
        viewed = { requirementVersion: rv, assignmentIdentity: ident, covers, assetVersion: av, context };
      }
      // A confirmation, a flag or an exception is about something the person saw: say which version of it.
      if (outcome !== "withdrawn" && !viewed) return bad("Send what you were looking at, so the statement is attached to it and nothing else.");
      return { ok: true, cmd: { op: "assert", id: aid, requirementId: rid, assignmentId, stage, outcome, note, expiresAt, viewed } };
    }
    case "call.invite": {
      const aid = id("assignmentId");
      return aid ? { ok: true, cmd: { op: "call.invite", assignmentId: aid } } : bad("Say which assignment.");
    }
    case "call.issue": {
      const ids = Array.isArray(o.assignmentIds) ? (o.assignmentIds as unknown[]) : null;
      if (!ids || ids.length === 0 || ids.length > 200 || !ids.every((x) => typeof x === "string" && UUID.test(x))) return bad("Say which assignments to issue (up to 200).");
      return { ok: true, cmd: { op: "call.issue", assignmentIds: [...new Set(ids as string[])] } };
    }
    case "call.respond": {
      const aid = id("assignmentId");
      const response = o.response === "accepted" || o.response === "declined" ? o.response : null;
      if (!aid || !response) return bad("Say accepted or declined.");
      const v = int(o.callVersion, 1, 1e9);
      return v !== null && v !== undefined ? { ok: true, cmd: { op: "call.respond", assignmentId: aid, response, callVersion: v } } : bad("Send the call you are answering: reload to see its current details, then answer.");
    }
    case "call.acknowledge": {
      const aid = id("assignmentId");
      const v = int(o.callVersion, 1, 1e9);
      return aid && v !== null && v !== undefined ? { ok: true, cmd: { op: "call.acknowledge", assignmentId: aid, callVersion: v } } : bad("Send the call you are acknowledging.");
    }
    case "person.save": {
      const pid = id("id");
      const name = str(o.name, 120);
      if (!pid || !name) return bad("A person needs a name.");
      const department = str(o.department, 80);
      const userId = o.userId === undefined || o.userId === null || o.userId === "" ? null : typeof o.userId === "string" && UUID.test(o.userId) ? o.userId : undefined;
      const phone = str(o.phone, 40), email = str(o.email, 200);
      if (department === undefined || userId === undefined || phone === undefined || email === undefined) return bad("One of the fields is not valid.");
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad("That email address doesn't look right.");
      if (phone && !/^[0-9+()\-.\s]{5,40}$/.test(phone)) return bad("That phone number doesn't look right.");
      const ev = o.expectedVersion === undefined || o.expectedVersion === null ? null : int(o.expectedVersion, 1, 1e9);
      if (ev === undefined) return bad("expectedVersion must be a whole number.");
      return { ok: true, cmd: { op: "person.save", id: pid, expectedVersion: ev, name, department: department ?? null, userId: userId ?? null, phone: phone ?? null, email: email ?? null, setContact: o.setContact === true } };
    }
    case "media.save": {
      const mid = id("id");
      const name = str(o.name, 160);
      const kind = MEDIA_KINDS.find((k) => k === o.kind);
      const url = safeUrl(o.locationUrl);
      if (!mid || !name || !kind || url === undefined) return bad("A media file needs a name, a kind and (optionally) a valid web link.");
      const ev = o.expectedVersion === undefined || o.expectedVersion === null ? null : int(o.expectedVersion, 1, 1e9);
      if (ev === undefined) return bad("expectedVersion must be a whole number.");
      return { ok: true, cmd: { op: "media.save", id: mid, expectedVersion: ev, name, kind, locationUrl: url ?? null, essential: o.essential === true } };
    }
    case "media.replace":
    case "media.review":
    case "media.cache": {
      const mid = id("id");
      const ev = int(o.expectedVersion, 1, 1e9);
      if (!mid || ev === null || ev === undefined) return bad("Send the file and the version you are looking at.");
      if (o.op === "media.replace") {
        const url = safeUrl(o.locationUrl);
        if (url === undefined) return bad("That link isn't valid.");
        return { ok: true, cmd: { op: "media.replace", id: mid, expectedVersion: ev, locationUrl: url ?? null } };
      }
      if (o.op === "media.review") {
        const approval = o.approval === "approved" || o.approval === "rejected" ? o.approval : null;
        return approval ? { ok: true, cmd: { op: "media.review", id: mid, expectedVersion: ev, approval } } : bad("Say approved or rejected.");
      }
      return { ok: true, cmd: { op: "media.cache", id: mid, expectedVersion: ev } };
    }
    case "media.access": {
      const mid = id("id");
      const ev = int(o.expectedVersion, 1, 1e9);
      return mid && ev !== null && ev !== undefined && typeof o.accessible === "boolean" ? { ok: true, cmd: { op: "media.access", id: mid, expectedVersion: ev, accessible: o.accessible } } : bad("Say which version of the file you checked and whether it opens.");
    }
    case "essential.save": {
      const key = ESSENTIAL_KEYS.find((k) => k === o.key);
      const body = long(o.body, 4000);
      const audience = o.audience === "all" || o.audience === "crew" ? o.audience : null;
      const assetId = o.assetId === undefined || o.assetId === null || o.assetId === "" ? null : typeof o.assetId === "string" && UUID.test(o.assetId) ? o.assetId : undefined;
      if (!key || !audience || body === undefined || assetId === undefined) return bad("Choose which essential, who sees it, and keep the text to 4000 characters.");
      const ev = o.expectedVersion === undefined || o.expectedVersion === null ? null : int(o.expectedVersion, 1, 1e9);
      if (ev === undefined) return bad("expectedVersion must be a whole number.");
      return { ok: true, cmd: { op: "essential.save", key, expectedVersion: ev, body: body ?? "", audience, assetId } };
    }
    default:
      return bad("That command isn't known.");
  }
}
