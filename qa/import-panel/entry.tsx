// Mounted-test harness for the ACTUAL CsvImportPanel. Fixture transport only:
// every request goes to an in-page queue the test answers by hand, so nothing
// ever leaves the page and there is no server or database. The test drives it
// through window.__h.
import { createRoot } from "react-dom/client";
import { CsvImportPanel, type CsvImportApi } from "@/components/cue-sheet/csv-import-panel";

type Call = { url: string; body?: string; resolve: (r: Response) => void; reject: (e: unknown) => void; signal: AbortSignal };
const w = window as unknown as Record<string, unknown>;
const cfg = (w.__cfg ?? {}) as { sessions: unknown[]; defaultSessionId: string | null };
const posts: Call[] = [];
const gets: Call[] = [];
const done: unknown[] = [];
const events: string[] = [];

const api: CsvImportApi = {
  post: (url, body, signal) =>
    new Promise((resolve, reject) => {
      posts.push({ url, body, resolve, reject, signal });
      signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
  get: (url, signal) =>
    new Promise((resolve, reject) => {
      gets.push({ url, resolve, reject, signal });
      signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
};

// What import_cue_sheet does with a submitted session id (migration 20260930000000):
// keep the event's own id if it exists, else its scoped form if that exists,
// else the plain id if globally free, else the scoped form. `stored` is the event's stored ids.
const SUFFIX = "~a1b2c3d4";
function serverMap(submitted: string, stored: string[]): string {
  if (stored.includes(submitted)) return submitted;
  if (stored.includes(submitted + SUFFIX)) return submitted + SUFFIX;
  return submitted; // free globally in this fixture
}

w.__h = {
  posts: () => posts.map((p) => ({ url: p.url, body: p.body ? JSON.parse(p.body) : null, aborted: p.signal.aborted })),
  gets: () => gets.map((g) => ({ url: g.url, aborted: g.signal.aborted })),
  done: () => done,
  events: () => events,
  /** Answer POST #i as the real server would for this payload. */
  answerSuccess: (i: number) => {
    const body = JSON.parse(posts[i].body!);
    const stored = (cfg.sessions as { id: string }[]).map((s) => s.id);
    const sessionIds: Record<string, string> = {};
    for (const s of body.sheet.sessions) sessionIds[s.id] = serverMap(s.id, stored);
    posts[i].resolve(new Response(JSON.stringify({ ok: true, sessionsWritten: body.sheet.sessions.length, programsWritten: body.sheet.programs.length, sessionIds }), { status: 200 }));
    return sessionIds;
  },
  /** Which stored session the server would write into for POST #i. */
  target: (i: number) => {
    const body = JSON.parse(posts[i].body!);
    const stored = (cfg.sessions as { id: string }[]).map((s) => s.id);
    return body.sheet.sessions.map((s: { id: string }) => ({ submitted: s.id, writesInto: serverMap(s.id, stored), existed: stored.includes(serverMap(s.id, stored)) }));
  },
  answerRaw: (i: number, status: number, text: string) => posts[i].resolve(new Response(text, { status })),
  answerHungBody: (i: number) => posts[i].resolve(new Response(new ReadableStream({ start() {} }), { status: 200 })),
  rejectPost: (i: number) => posts[i].reject(new TypeError("connection lost")),
  answerGet: (i: number, rows: unknown[] | null) =>
    gets[i].resolve(rows === null ? new Response("nope", { status: 500 }) : new Response(JSON.stringify({ ok: true, programs: rows }), { status: 200 })),
  rejectGet: (i: number) => gets[i].reject(new TypeError("offline")),
};

const root = createRoot(document.getElementById("root")!);
(w.__h as Record<string, unknown>).unmount = () => root.unmount();
root.render(
  <CsvImportPanel
    eventId={(w.__cfg as { eventId?: string }).eventId ?? "event-1"}
    eventName="Fixture event"
    sessions={cfg.sessions as never}
    defaultSessionId={cfg.defaultSessionId}
    onDone={(d) => done.push(d)}
    onCancel={() => events.push("cancel")}
    onLateSuccess={() => events.push("late-success")}
    onLeftUnresolved={(t) => events.push(`left:${t}`)}
    api={api}
  />
);
