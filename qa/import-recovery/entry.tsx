// Mounted-test harness for the ACTUAL AI document import panel and the Excel upload panel, with the recovery
// controller they share. Fixture transport only: window.fetch is replaced by an in-page queue the test answers by
// hand, so nothing leaves the page, no AI provider is called and there is no server or database.
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { AiImportPanel } from "@/components/forms/ai-import-panel";
import { UploadPanel } from "@/components/cue-sheet/upload-panel";

type Call = { url: string; method: string; body: unknown; resolve: (r: Response) => void; reject: (e: unknown) => void; signal?: AbortSignal };
const w = window as unknown as Record<string, unknown>;
const cfg = w.__cfg as { mode: "ai" | "excel"; sessions: unknown[] };
const calls: Call[] = [];
const events: string[] = [];
const done: unknown[] = [];

window.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    let body: unknown = init?.body ?? null;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch { /* keep text */ }
    } else if (body instanceof FormData) {
      const o: Record<string, unknown> = {};
      for (const [k, v] of body.entries()) o[k] = typeof v === "string" ? v : { file: (v as File).name, size: (v as File).size };
      body = o;
      (w.__forms as FormData[]).push(init!.body as FormData);
    }
    calls.push({ url: String(input), method: init?.method ?? "GET", body, resolve, reject, signal: init?.signal ?? undefined });
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  })) as typeof fetch;
w.__forms = [] as FormData[];

const root = createRoot(document.getElementById("root")!);
function mount() {
  root.render(
    <ToastProvider>
      {cfg.mode === "ai" ? (
        <AiImportPanel eventId="event-1" sessions={cfg.sessions as never} onDone={(d) => done.push(d)} onCancel={() => events.push("cancel")} onLateSuccess={() => events.push("late-success")} onLeftUnresolved={(t) => events.push(`left:${t}`)} onBusyChange={(b) => events.push(`busy:${b}`)} />
      ) : (
        <UploadPanel eventId="event-1" sessions={cfg.sessions as never} onDone={(d) => done.push(d)} onCancel={() => events.push("cancel")} onLateSuccess={() => events.push("late-success")} onLeftUnresolved={(t) => events.push(`left:${t}`)} onBusyChange={(b) => events.push(`busy:${b}`)} />
      )}
    </ToastProvider>
  );
}
mount();

const J = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
w.__h = {
  calls: () => calls.map((c) => ({ url: c.url, method: c.method, body: c.body, aborted: !!c.signal?.aborted })),
  events: () => events,
  done: () => done,
  unmount: () => root.render(<></>),
  json: (i: number, status: number, b: unknown) => calls[i].resolve(J(status, b)),
  raw: (i: number, status: number, text: string) => calls[i].resolve(new Response(text, { status })),
  reject: (i: number) => calls[i].reject(new TypeError("fixture: connection lost")),
  /** Headers arrive but the body never finishes. */
  hungBody: (i: number) => calls[i].resolve(new Response(new ReadableStream({ start() {} }), { status: 200 })),
  /** The bytes that were actually sent for upload call i. */
  sentFileText: async (formIndex: number) => (((w.__forms as FormData[])[formIndex].get("file")) as File).text(),
};
