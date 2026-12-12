// Where an AI or Excel import will write, worked out BEFORE the request and frozen with it.
//
// The server decides the stored id of each imported session (migration
// 20260930000000 and import_cue_sheet): the event's own session with the same
// id is kept; otherwise its event-scoped form `<id>~<hash>`; otherwise the id
// is new. The review screens warn by day/session LABEL. The two can disagree
// (a session renamed after it was created keeps its old id), so a read-only
// comparison is only offered when both agree on ONE session. Otherwise the
// recovery card says so and lists every session that may have been written.

import type { ParsedSession } from "@/lib/parse-cuesheet";
import type { Session } from "@/lib/types";
import { replacedSessions } from "@/lib/cue-sheet-import-result";
import type { ImportInput } from "./import-attempt";

export interface SessionTarget {
  sourceId: string;
  label: string;
  /** The stored id the server would write into by id, or null when it would create a new session. */
  byId: string | null;
  /** Stored sessions with the same day and session label. */
  byLabel: string[];
  /** Two or more event-scoped candidates for one id: the server's choice cannot be predicted here. */
  ambiguous: boolean;
}

export function predictTargets(parsed: ParsedSession[], stored: Session[]): SessionTarget[] {
  return parsed.map((s) => {
    const exact = stored.find((x) => x.id === s.id);
    const scoped = stored.filter((x) => x.id.startsWith(`${s.id}~`));
    return {
      sourceId: s.id,
      label: `${s.day_label} • ${s.session_label}`,
      byId: exact ? exact.id : scoped.length === 1 ? scoped[0].id : null,
      byLabel: replacedSessions(stored, [s]).map((x) => x.id),
      ambiguous: !exact && scoped.length > 1,
    };
  });
}

export function importDestination(parsed: ParsedSession[], stored: Session[]): ImportInput["destination"] {
  const targets = predictTargets(parsed, stored);
  const label = (id: string) => {
    const s = stored.find((x) => x.id === id);
    return s ? `${s.dayLabel} • ${s.sessionLabel}` : id;
  };
  const touched = new Set<string>();
  for (const t of targets) {
    if (t.byId) touched.add(t.byId);
    for (const id of t.byLabel) touched.add(id);
  }
  const inspect = [...touched].map((id) => ({ id, label: label(id) }));
  const names = parsed.map((s) => `“${s.day_label} • ${s.session_label}”`).join(", ");

  if (targets.length === 1) {
    const t = targets[0];
    const agree = t.byId !== null && !t.ambiguous && t.byLabel.length === 1 && t.byLabel[0] === t.byId;
    if (agree) {
      const dest = stored.find((x) => x.id === t.byId)!;
      return { existingId: dest.id, label: label(dest.id), preIds: dest.items.map((p) => p.id), inspect };
    }
    if (t.byId === null && t.byLabel.length === 0) {
      return { existingId: null, label: t.label, preIds: null, inspect };
    }
    return {
      existingId: null,
      label: t.label,
      preIds: null,
      inspect,
      unavailableText: `The server stores this import under its own session id, and by id and by name it points at ${t.byId ? "one session" : "no existing session"} while ${t.byLabel.length ? `${t.byLabel.length} session${t.byLabel.length === 1 ? "" : "s"} share${t.byLabel.length === 1 ? "s" : ""} its name` : "none share its name"}. A comparison would be a guess, so none is offered. Open ${inspect.length ? "the session(s) below" : "the session list"} to look. Nothing is sent again.`,
    };
  }
  const newCount = targets.filter((t) => t.byId === null && t.byLabel.length === 0).length;
  return {
    existingId: null,
    label: `${targets.length} sessions`,
    preIds: null,
    inspect,
    unavailableText: `This import writes ${targets.length} sessions (${names})${newCount ? `, ${newCount} of them new, with ids the server chooses` : ""}. A read-only comparison is only offered for a single session, so check each one yourself${inspect.length ? " with the links below" : " in the session list"}. Nothing is sent again.`,
  };
}
