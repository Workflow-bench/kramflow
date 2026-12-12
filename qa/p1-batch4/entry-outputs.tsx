// Mounted harness for the Batch 4 output dialogs: the REAL ExportDialog and SharePreview with fetch replaced by a scripted fixture
// (no server, database or shared demo). The scripted answers imitate what the real routes return; they are not the routes.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { ExportDialog } from "@/components/cue-sheet/export-dialog";
import { SharePreview } from "@/components/dashboard/share-preview";

type Hit = { url: string };
const w = window as unknown as { __cfg: { which: "export" | "share"; viewer?: boolean; audience?: string; fail?: boolean }; __hits: Hit[] };
w.__hits = [];
const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

const exportPreview = (u: URL) => {
  const issue = u.searchParams.get("issue");
  const format = u.searchParams.get("format");
  const viewer = !!w.__cfg.viewer;
  const cols = [{ key: "name", header: "Name" }, { key: "start", header: "Start" }, ...(viewer ? [] : [{ key: "presenterContact", header: "Presenter contact" }])];
  return {
    ok: true,
    preview: {
      format, pack: u.searchParams.get("pack") ?? "full",
      provenanceRows: [["Plan", issue ? "Issued version 2" : "DRAFT (not issued)"], ["Event time zone", "Asia/Kolkata"], ...(viewer ? [["Contacts", "Presenter contacts are not included for your access."]] : [["Contacts", "Contacts are the current ones, not the issued version's."]])],
      columns: cols, omitted: viewer ? [{ key: "presenterContact", header: "Presenter contact", reason: "viewers do not receive contact details" }] : [],
      privateIncluded: viewer ? [] : ["Presenter contact"], xlsxNote: format === "xlsx" ? "The Excel file carries provenance on an info sheet." : null,
      sessions: [{ id: "s1", label: "Day 1 Morning", cues: 12 }], sample: [],
    },
  };
};
const screen = (type: string, label: string, included: string[], contacts: boolean) => ({ type, label, included, withheld: [{ field: "notes", reason: "operator-private; never sent" }, ...(contacts ? [] : [{ field: "presenterContact", reason: "needs a backstage link" }])], contactsDelivered: contacts, sample: [{ title: "Opening" }] });

window.fetch = ((input: RequestInfo | URL) => {
  const u = new URL(String(input), "http://x");
  w.__hits.push({ url: u.pathname + u.search });
  if (w.__cfg.fail) return Promise.reject(new TypeError("fixture dropped answer"));
  if (u.pathname.endsWith("/issues")) return json(200, { ok: true, issues: [{ id: "i2", versionNumber: 2, label: "After rehearsal", issuedAt: "2026-10-26T10:00:00Z" }, { id: "i1", versionNumber: 1, label: null, issuedAt: "2026-10-25T10:00:00Z" }] });
  if (u.pathname === "/api/cue-sheet/export") return json(200, exportPreview(u));
  if (u.pathname.endsWith("/preview")) {
    const b = w.__cfg.audience === "backstage";
    return json(200, { ok: true, audience: b ? "backstage" : "public", active: true, screens: [screen("general", "General", ["title", "scheduledStart"], false), screen("green-room", "Green Room", ["title", "presenterContact"], b)] });
  }
  return json(404, { ok: false });
}) as typeof fetch;

function App() {
  const [open, setOpen] = useState(true);
  return (
    <ToastProvider>
      <button id="opener" onClick={() => setOpen(true)}>Open</button>
      {w.__cfg.which === "export" ? (
        <ExportDialog open={open} onClose={() => setOpen(false)} eventId="event-1" sessions={[{ id: "s1", label: "Day 1 Morning" }]} activeSessionId="s1" />
      ) : (
        <SharePreview linkId={open ? "l1" : null} label="Green room iPad" onClose={() => setOpen(false)} />
      )}
    </ToastProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
