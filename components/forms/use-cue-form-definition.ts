"use client";

import { useCallback, useEffect, useState } from "react";
import { boundedRead } from "@/lib/bounded-read";
import { DEFAULT_CONFIG, type FormFieldConfig } from "@/lib/form-config";
import { parseFormRead } from "@/lib/domain/form-contract";

// The cue form's field definition for ONE event, read strictly. Only an explicit, present null means "the standard fields"; an unreadable, partial, wrong-event or invalid answer is "unavailable" and the form says so
// instead of quietly showing the standard form. Bounded (headers and body, not dependent on abort). Nothing is read again by itself: the person's Try again is the only retry. Unsent cue drafts live in ProgramForm and are
// never touched by this read.
export type CueDefinition = { s: "loading" } | { s: "ready"; fields: FormFieldConfig[]; custom: boolean } | { s: "unavailable"; message: string };
const READ_MS = 8000;

export function useCueFormDefinition(eventId: string): { def: CueDefinition; retry: () => void; reread: () => void } {
  const [def, setDef] = useState<CueDefinition>({ s: "loading" });
  const [n, setN] = useState(0);
  const retry = useCallback(() => { setDef({ s: "loading" }); setN((x) => x + 1); }, []);
  /** A read-only re-read that does not blank the form: whatever the form holds is untouched, and the fields shown follow the answer. */
  const reread = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    let live = true;
    const out = (d: CueDefinition) => { if (live) setDef(d); };
    boundedRead(`/api/events/${encodeURIComponent(eventId)}`, READ_MS).then((r) => {
      if (r.status === 401 || r.status === 403) return out({ s: "unavailable", message: "You no longer have access to this event, so its cue form fields can't be read." });
      if (r.status === 404) return out({ s: "unavailable", message: "This event couldn't be found, so its cue form fields can't be read." });
      if (!r.ok) return out({ s: "unavailable", message: "This event's cue form fields couldn't be read." });
      const read = parseFormRead(r.json, eventId);
      if (read.kind === "standard") return out({ s: "ready", fields: DEFAULT_CONFIG, custom: false });
      if (read.kind === "custom") return out({ s: "ready", fields: read.def.fields, custom: true });
      if (read.kind === "invalid") return out({ s: "unavailable", message: "This event's saved cue form fields are not valid, so the form can't be shown. The event owner can fix this in Settings, under Form fields." });
      out({ s: "unavailable", message: "The server's answer about this event's cue form fields was incomplete, so the form can't be shown." });
    }).catch(() => out({ s: "unavailable", message: "This event's cue form fields took too long to read or the connection failed." }));
    return () => { live = false; };
  }, [eventId, n]);
  return { def, retry, reread };
}
