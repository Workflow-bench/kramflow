// Read-only "what does the server show now" checks for the new plan mutations (R1 correction F4). Each one only READS,
// has its own short deadline, and says what it saw. None of them claims the earlier request did or did not apply: a cue that
// looks cancelled might have been cancelled by someone else, a copy that exists might be someone else's.

const CHECK_MS = 8_000;

async function getJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const handle = setTimeout(() => controller.abort(), CHECK_MS);
  try {
    const res = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!res.ok) throw new Error(String(res.status));
    return await res.json();
  } finally {
    clearTimeout(handle);
  }
}

interface CueRow {
  id: string;
  name: string;
  status: string;
  version?: number;
}
async function cuesOf(eventId: string, sessionId: string): Promise<CueRow[]> {
  const j = (await getJson(`/api/programs?eventId=${encodeURIComponent(eventId)}&sessionId=${encodeURIComponent(sessionId)}`)) as { programs?: CueRow[] } | null;
  if (!j || !Array.isArray(j.programs)) throw new Error("bad shape");
  return j.programs;
}

export const checkCueStatus = (eventId: string, sessionId: string, cueId: string, name: string) => async (): Promise<string> => {
  const cue = (await cuesOf(eventId, sessionId)).find((c) => c.id === cueId);
  if (!cue) return `“${name}” isn't in this session's list right now.`;
  return cue.status === "cut" ? `“${name}” currently shows as cancelled (cut).` : `“${name}” currently shows as active (status ${cue.status}).`;
};

export const checkCopies = (eventId: string, sessionId: string, name: string, before: number) => async (): Promise<string> => {
  const copyName = `${name} (copy)`;
  const now = (await cuesOf(eventId, sessionId)).filter((c) => c.name === copyName).length;
  return now === before
    ? `There ${before === 1 ? "is" : "are"} ${now} cue${now === 1 ? "" : "s"} named “${copyName}”, the same number as before you pressed Duplicate.`
    : `There ${now === 1 ? "is" : "are"} now ${now} cue${now === 1 ? "" : "s"} named “${copyName}” (${before} before you pressed Duplicate).`;
};

export const checkSessionFlags = (eventId: string, sessionId: string, label: string) => async (): Promise<string> => {
  const j = (await getJson(`/api/events/${encodeURIComponent(eventId)}/plan`)) as { sessions?: { id: string; archivedAt?: string | null; cancelledAt?: string | null }[] } | null;
  if (!j || !Array.isArray(j.sessions)) throw new Error("bad shape");
  const s = j.sessions.find((x) => x.id === sessionId);
  if (!s) return `${label} isn't in the plan right now.`;
  const flags = [s.archivedAt ? "archived" : null, s.cancelledAt ? "cancelled" : null].filter(Boolean);
  return flags.length ? `${label} currently shows as ${flags.join(" and ")}.` : `${label} currently shows as neither archived nor cancelled.`;
};

export const countCopies = (rows: { name: string }[], name: string): number => rows.filter((r) => r.name === `${name} (copy)`).length;

/** Read-only: how many cues the target show lists right now. It says only what is listed; it cannot say which request made them. */
export const checkShowCueCount = (eventId: string, sessionId: string, what: string) => async (): Promise<string> => {
  const n = (await cuesOf(eventId, sessionId)).length;
  return `${what}: the target show lists ${n} cue${n === 1 ? "" : "s"} right now. Look at the end of its list for the copies; this does not prove whether your request made them.`;
};

/** Read-only: whether a deleted-cue entry is still in the deleted list. */
export const checkTrashEntry = (eventId: string, trashId: string, name: string) => async (): Promise<string> => {
  const j = (await getJson(`/api/events/${encodeURIComponent(eventId)}/trash`)) as { entries?: { id: string }[]; enabled?: boolean } | null;
  if (!j || !Array.isArray(j.entries)) throw new Error("bad shape");
  return j.entries.some((e) => e.id === trashId) ? `“${name}” is still in the deleted list. That suggests it has not been restored, but another request could still be on its way.` : `“${name}” is no longer in the deleted list. It was restored by this request or another one; look for it at the end of its show.`;
};
