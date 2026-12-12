import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import { importHistoryAfter } from "@/lib/domain/provenance";

// KF-269: after a successful import, say in the accountable history that this content was IMPORTED. It is a separate, best-effort step AFTER the atomic import (which stays one RPC with no
// other writes): a missing history table or a failed write never undoes the import, and the answer says whether it was recorded. The entry names the real importer, the real time and the
// real counts; it invents no earlier actor, time, actual or acknowledgement.
export async function recordImportProvenance(eventId: string, actorId: string, source: string, written: { sessions: number; cues: number; firstSessionId?: string }): Promise<"recorded" | "not recorded"> {
  try {
    const db = supabaseAdmin();
    const name = await getUserDisplayName(db, actorId);
    const r = await appendHistory(db, { eventId, kind: "show", objectId: written.firstSessionId ?? eventId, action: "import.applied", actorId, actorName: name, summary: `Imported ${written.cues} cue${written.cues === 1 ? "" : "s"} in ${written.sessions} show${written.sessions === 1 ? "" : "s"} (${source}). Imported content is not an observation.`, after: importHistoryAfter(source, { sessions: written.sessions, cues: written.cues }, new Date().toISOString()) });
    return r === "recorded" ? "recorded" : "not recorded";
  } catch { return "not recorded"; }
}
