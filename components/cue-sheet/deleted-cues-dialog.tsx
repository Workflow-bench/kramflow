"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { AttemptsFor, useMutations } from "@/components/cue-sheet/mutation-context";
import { checkTrashEntry } from "@/lib/plan/mutation-checks";
import { Modal } from "@/components/ui/modal";

interface Entry { id: string; name: string; deletedByName: string | null; deletedAt: string }
type Load = { s: "loading" } | { s: "off" } | { s: "error" } | { s: "ready"; entries: Entry[] };

// Deleted cues that can still be restored (KF-064). A restore puts the cue back at the end of its show as plain plan content: nothing that happened
// live is replayed, and a cue's earlier "went on air" record stays what it was.
export function DeletedCuesDialog({ eventId, open, onClose, onRestored }: { eventId: string; open: boolean; onClose: () => void; onRestored: () => void }) {
  const [load, setLoad] = useState<Load>({ s: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const { run } = useMutations();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const read = useCallback(() => {
    fetch(`/api/events/${encodeURIComponent(eventId)}/trash`, { cache: "no-store" })
      .then((r) => r.json().then((d) => ({ r, d })))
      .then(({ r, d }) => setLoad(!r.ok || !d.ok ? { s: "error" } : d.enabled === false ? { s: "off" } : { s: "ready", entries: d.entries ?? [] }))
      .catch(() => setLoad({ s: "error" }));
  }, [eventId]);
  useEffect(() => { if (open) read(); }, [open, read]);
  if (!open) return null;

  // Restore uses the shared bounded lifecycle (R1 F5): a lost or unreadable answer is unknown, never "nothing was changed"; nothing is sent again automatically.
  const restore = async (e: Entry) => {
    setBusy(e.id);
    setNote(null);
    const res = await run({ key: `restore:${e.id}`, label: `Restore “${e.name}”`, url: `/api/events/${encodeURIComponent(eventId)}/trash`, method: "POST", body: { trashId: e.id }, okMessage: "Restored.", confirms: (j) => !!j && (j as { ok?: unknown }).ok === true, check: checkTrashEntry(eventId, e.id, e.name), stopWarning: "Look at the end of its show before restoring again: it may already be back." });
    if (res.kind === "ok") { setNote({ ok: true, text: `Restored "${e.name}" at the end of its show.` }); onRestored(); }
    else if (res.kind === "unknown") setNote({ ok: false, text: `${res.message} It is listed on the page as waiting; check whether it is back before trying again.` });
    else setNote({ ok: false, text: res.message });
    setBusy(null);
    read();
  };

  return (
    <Modal open onClose={onClose} title="Deleted cues" size="md">
      <div className="flex flex-col gap-3" data-deleted-cues>
        <AttemptsFor prefix="restore:" />
        {load.s === "loading" && <p className="text-console-sm text-muted" role="status">Loading…</p>}
        {load.s === "error" && <p className="text-console-sm text-status-red" role="alert">Couldn&apos;t read deleted cues. <button type="button" className="underline cursor-pointer" onClick={read}>Try again</button></p>}
        {load.s === "off" && <p className="text-console-sm text-muted">Restoring deleted cues isn&apos;t enabled on this database yet. Deleted cues can still be undone for a few seconds after deleting.</p>}
        {load.s === "ready" && load.entries.length === 0 && <p className="text-console-sm text-muted">No deleted cues to restore.</p>}
        {load.s === "ready" && load.entries.length > 0 && (
          <ul className="flex flex-col gap-1">
            {load.entries.map((e) => (
              <li key={e.id} className="flex items-center gap-3 rounded-control border border-line-soft px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block text-console-sm text-primary [overflow-wrap:anywhere]">{e.name}</span>
                  <span className="block text-console-meta text-muted-2">Deleted {new Date(e.deletedAt).toLocaleString()}{e.deletedByName ? ` by ${e.deletedByName}` : ""}</span>
                </span>
                <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void restore(e)}>{busy === e.id ? "Restoring…" : "Restore"}</Button>
              </li>
            ))}
          </ul>
        )}
        {note && <p role={note.ok ? "status" : "alert"} className={note.ok ? "text-console-meta text-status-green" : "text-console-meta text-status-red"}>{note.text}</p>}
        <div className="flex justify-end"><Button variant="primary" size="sm" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}
