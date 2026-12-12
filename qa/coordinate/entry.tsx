import "../p2-r1/records-fixture";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { RecordsView } from "@/components/records/records-view";
import { cfg, EVENT } from "../p2-r1/records-fixture";

// The link the page would pass, changeable while mounted (same-page client navigation / a browser query update) through window.__nav.
type Link = { kind: string | null; target: { kind: string; id: string } | null };
const w = window as unknown as { __nav: (l: Link) => void; __cfg: { kind?: string; target?: { kind: string; id: string } }; __coord: Coord };
interface Coord { hold: string | null; bad: string | null; badKind: string | null; waiting: (() => void)[]; release: () => void; reads: string[] }

// A controlled transport for READS only, laid over the records fixture: hold the read of one kind, or answer a kind with a malformed reply. Writes are untouched.
const coord: Coord = { hold: null, bad: null, badKind: null, waiting: [], reads: [], release() { this.waiting.splice(0).forEach((f) => f()); } };
w.__coord = coord;
const original = window.fetch;
const J = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const viewer = { userId: "manager-a", manager: true, writable: ["task", "comment"], planEdit: true };
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const kind = /\/records\?kind=([a-z_]+)/.exec(url)?.[1];
  if (!kind || (init?.method ?? "GET").toUpperCase() !== "GET") return original(input, init);
  coord.reads.push(kind);
  if (coord.hold === kind) await new Promise<void>((r) => coord.waiting.push(r));
  if (coord.bad && (!coord.badKind || coord.badKind === kind)) {
    const rec = { id: "r1", kind, data: { title: "x" }, state: null, version: 1, createdAt: "2026-11-06T10:00:00Z", updatedAt: "2026-11-06T10:00:00Z", createdBy: "u", createdByName: "U" };
    switch (coord.bad) {
      case "noViewer": return J({ ok: true, enabled: true, records: [] });
      case "viewerTypes": return J({ ok: true, enabled: true, records: [], viewer: { userId: 7, manager: "yes", writable: "all", planEdit: 1 } });
      case "noWritable": return J({ ok: true, enabled: true, records: [], viewer: { userId: "manager-a", manager: true } });
      case "recordNoData": return J({ ok: true, enabled: true, records: [{ ...rec, data: undefined }], viewer });
      case "recordWrongKind": return J({ ok: true, enabled: true, records: [{ ...rec, kind: "availability" }], viewer });
      case "recordNoId": return J({ ok: true, enabled: true, records: [{ ...rec, id: 5 }], viewer });
      case "recordBadVersion": return J({ ok: true, enabled: true, records: [{ ...rec, version: "1" }], viewer });
      case "recordsNotArray": return J({ ok: true, enabled: true, records: {}, viewer });
      case "okOnly": return J({ ok: true });
      case "html": return new Response("<html>gateway</html>", { status: 200 });
      case "e503": return J({ ok: false }, 503);
      case "refused": return J({ ok: false }, 403);
      case "hang": return new Promise<Response>((_, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
      case "hangBody": return new Response(new ReadableStream({ start(c) { init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError"))); } }), { status: 200, headers: { "content-type": "application/json" } });
      case "otherAccount": return J({ ok: true, enabled: true, records: [], viewer: { ...viewer, userId: "someone-else" } });
    }
  }
  return original(input, init);
}) as typeof fetch;

function App() {
  const [link, setLink] = useState<Link>({ kind: cfg.kind ?? "task", target: w.__cfg.target ?? null });
  useEffect(() => { w.__nav = setLink; }, []);
  return <ToastProvider><RecordsView eventId={EVENT} initialKind={link.kind} target={link.target} /></ToastProvider>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
