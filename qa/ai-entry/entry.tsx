// Mounted-test harness for the four ACTUAL AI entry points: AiReadinessReview,
// AlertComposer (drafting), AiReportSummary and AiImportPanel. Fixture transport
// only: window.fetch is replaced by a scripted queue, so nothing leaves the page
// and no provider is ever called. Shell hooks (event id, store, sessions) are
// stubbed by the test's esbuild aliases (see ai-entry.mounted.test.ts).
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { MessageDraftsProvider } from "@/lib/message-drafts";
import { AiReadinessReview } from "@/components/operator/ai-readiness-review";
import { AiReportSummary } from "@/components/operator/ai-report-summary";
import { AlertComposer } from "@/components/operator/alert-composer";
import { AiImportPanel } from "@/components/forms/ai-import-panel";
import { sessionsFixture, stateFixture, storeCalls } from "./stubs-data";

type Reply = { status?: number; json?: unknown; text?: string; throw?: boolean; hang?: boolean };
const w = window as unknown as Record<string, unknown>;
const script = ((w.__script as Record<string, Reply[]>) ?? {}) as Record<string, Reply[]>;
const calls: { url: string; method: string; body: unknown }[] = [];

function key(url: string): string {
  return url.replace(/^.*\/api\/ai\//, "").replace(/\?.*$/, "");
}
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const k = key(url);
  let body: unknown = init?.body ?? null;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { /* keep text */ }
  } else if (body instanceof FormData) {
    body = Object.fromEntries([...body.entries()].map(([a, b]) => [a, typeof b === "string" ? b : `[file ${(b as File).name}]`]));
  }
  calls.push({ url, method: init?.method ?? "GET", body });
  const queue = script[k];
  const reply = queue && queue.length > 0 ? (queue.length > 1 ? queue.shift()! : queue[0]) : { status: 404, json: { ok: false, error: "no fixture" } };
  if (reply.throw) return Promise.reject(new TypeError("fixture: network error"));
  if (reply.hang) return new Promise(() => {});
  const text = reply.text ?? JSON.stringify(reply.json ?? {});
  return Promise.resolve(new Response(text, { status: reply.status ?? 200 }));
}) as typeof fetch;

w.__h = {
  calls: () => calls,
  statusCalls: () => calls.filter((c) => c.url.includes("/api/ai/status")).length,
  aiCalls: () => calls.filter((c) => !c.url.includes("/api/ai/status")),
  storeCalls: () => storeCalls,
  done: () => (w.__done as unknown[]) ?? [],
};
w.__done = [];

function App() {
  const [showComposer, setShowComposer] = useState(true);
  useEffect(() => {
    w.__toggleComposer = () => setShowComposer((v) => !v);
  }, []);
  return (
    <ToastProvider>
      <MessageDraftsProvider>
        <section aria-label="Readiness"><AiReadinessReview sessionId="s1" /></section>
        <section aria-label="Alerts">{showComposer && <AlertComposer embedded />}</section>
        <section aria-label="Report"><AiReportSummary eventId="event-1" eventName="Fixture event" sessions={sessionsFixture as never} state={stateFixture as never} /></section>
        <section aria-label="Import"><AiImportPanel eventId="event-1" sessions={sessionsFixture as never} onDone={(d) => (w.__done as unknown[]).push(d)} onCancel={() => {}} /></section>
      </MessageDraftsProvider>
    </ToastProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
