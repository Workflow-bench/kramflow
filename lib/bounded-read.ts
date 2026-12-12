import { READ_DEADLINE_MS } from "@/lib/use-readiness";

/**
 * One bounded read: the deadline covers the headers AND the body. If it passes while the body is still arriving the read ends as a timeout (AbortError), never as an unreadable or
 * empty body, so a hung body is not described as a malformed reply. A body that is not JSON comes back as `json: null` with the real status.
 * The deadline is also a race, not only an abort: a transport that never settles and ignores the abort signal still ends as a timeout when the deadline passes (its late answer is ignored).
 */
export async function boundedRead(url: string, ms = READ_DEADLINE_MS): Promise<{ status: number; ok: boolean; json: unknown }> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { ctl.abort(); reject(new DOMException("aborted", "AbortError")); }, ms);
  });
  const work = (async () => {
    const res = await fetch(url, { cache: "no-store", signal: ctl.signal });
    let json: unknown = null;
    try { json = await res.json(); } catch { if (ctl.signal.aborted) throw new DOMException("aborted", "AbortError"); }
    return { status: res.status, ok: res.ok, json };
  })();
  work.catch(() => {}); // an answer that arrives after the deadline is ignored, never an unhandled rejection
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
