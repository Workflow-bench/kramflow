"use client";

import { describeRowError } from "@/lib/import/row-error";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { replacedSessions, type ImportDone } from "@/lib/cue-sheet-import-result";
import { importDestination } from "@/lib/import/destinations";
import type { ParsedProgram, ParsedSession } from "@/lib/parse-cuesheet";
import type { Session } from "@/lib/types";
import { ImportAttemptCard } from "./import-attempt-card";
import { useImportAttempt } from "./use-import-attempt";

// Upload step of the cue-sheet import. Real requests go to /api/cue-sheet/upload
// through `api`; the production-excluded import harness passes a synthetic one.
export interface UploadApi {
  post(url: string, body: FormData, signal?: AbortSignal): Promise<Response>;
}

export const defaultUploadApi: UploadApi = {
  post: (url, body, signal) => fetch(url, { method: "POST", body, signal }),
};

export function UploadPanel({
  eventId,
  sessions,
  onDone,
  onCancel,
  onLateSuccess,
  onLeftUnresolved,
  onBusyChange,
  api = defaultUploadApi,
}: {
  eventId: string;
  sessions: Session[];
  onDone: (done: ImportDone) => void;
  onCancel: () => void;
  /** An abandoned attempt turned out to have been applied: refresh, nothing else. */
  onLateSuccess?: () => void;
  /** The panel closed while an attempt was unresolved. */
  onLeftUnresolved?: (text: string) => void;
  /** True while an import attempt is sending or unresolved, so other import methods are held back. */
  onBusyChange?: (busy: boolean) => void;
  api?: UploadApi;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ sessions: ParsedSession[]; programs: ParsedProgram[]; errors: { index: number; name: string; errors: string[]; fields?: string[] }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // After an unresolved attempt is abandoned, importing again is a NEW import that replaces what the
  // destination holds right now; the operator acknowledges that again.
  const [freshAck, setFreshAck] = useState<{ required: boolean; given: boolean }>({ required: false, given: false });

  const { attempt, state: attemptState, locked } = useImportAttempt({
    eventId,
    // The request body is the frozen copy of the file handed over at begin(); this only transports it.
    post: async (_json, signal, raw) => {
      const res = await api.post("/api/cue-sheet/upload", raw as FormData, signal);
      return { status: res.status, text: await res.text() }; // the same deadline covers the body
    },
    onDone,
    onLateSuccess,
    onLeftUnresolved,
    onBusyChange,
  });

  async function handlePreview() {
    if (!file || busy || locked) return;
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("eventId", eventId);
      const res = await api.post("/api/cue-sheet/upload?dryRun=1", body);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !Array.isArray(data.sessions) || !Array.isArray(data.programs) || !Array.isArray(data.errors)) {
        setError((data && typeof data.error === "string" && data.error) || "Failed to parse file");
        return;
      }
      setPreview(data);
      setFreshAck({ required: false, given: false });
    } catch {
      // A preview writes nothing, so trying again is safe.
      setError("Couldn't reach the server to read the file. Nothing was changed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  // Freeze the file's bytes and the reviewed rows, then hand them to the controller. The file is read
  // once here; nothing the operator does afterwards can change what is sent.
  async function handleConfirm() {
    if (!file || !preview || busy || locked) return;
    if (freshAck.required && !freshAck.given) return;
    setBusy(true);
    setError(null);
    try {
      const bytes = await file.arrayBuffer();
      const frozen = new FormData();
      frozen.append("file", new File([bytes], file.name, { type: file.type }));
      frozen.append("eventId", eventId);
      attempt.begin({
        eventId,
        sheet: { sessions: preview.sessions, partitions: [], programs: preview.programs },
        raw: frozen,
        destination: importDestination(preview.sessions, sessions),
      });
      setFreshAck({ required: false, given: false });
    } catch {
      setError("Couldn't read the file again to import it. Nothing was sent. Choose the file again.");
    } finally {
      setBusy(false);
    }
  }

  // Import is a wholesale replace, not a merge — /api/cue-sheet/upload's
  // own comment confirms it ("replaces each affected session's programs
  // wholesale") and session ids are a deterministic slug of day+session
  // label (lib/parse-cuesheet.ts, matching session-form.tsx's own id
  // scheme), so a parsed session whose label matches one that already
  // exists *will* land on that same id and silently delete its current
  // items. The preview never said so — this makes the real consequence
  // visible before Confirm rather than after.
  const sessionVerdicts = preview?.sessions.map((s) => ({
    session: s,
    replaces: replacedSessions(sessions, [s]).length > 0,
    itemCount: preview.programs.filter((p) => p.session_id === s.id).length,
  }));

  return (
    <div className="flex flex-col gap-4">
      {/* Report finding #8 — no downloadable template or example existed
          anywhere, so a first-time import meant guessing the expected
          format. This is the exact file lib/parse-cuesheet.ts's
          resolveColumns() expects (verified by round-tripping it through
          the real parser, not just eyeballed), with one filled example
          row showing a real item and a break. */}
      <a
        href="/templates/kramflow-cue-sheet-template.xlsx"
        download
        className="self-start text-console-sm text-accent hover:underline underline-offset-2"
      >
        Download the import template (.xlsx)
      </a>
      <input
        type="file"
        accept=".xlsx"
        disabled={locked}
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null);
          setPreview(null);
        }}
        className="text-console-sm text-muted file:mr-4 file:h-9 file:px-4 file:rounded-control file:border-0 file:bg-primary file:text-background file:font-medium file:cursor-pointer cursor-pointer"
      />

      {/* role="alert": a failed parse or import is announced, not only shown. */}
      {error && <p role="alert" className="text-console-meta text-status-red">{error}</p>}

      {!preview && (
        <div className="flex items-center gap-3">
          <Button variant="secondary" onClick={handlePreview} disabled={!file} loading={busy}>
            Preview
          </Button>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        </div>
      )}

      {preview && (
        <div className="flex flex-col gap-4">
          <p className="text-console-sm text-muted">
            Parsed {preview.sessions.length} sessions, {preview.programs.length} items.
            {preview.errors.length > 0 && (
              <span className="text-status-red"> {preview.errors.length} rows have validation errors.</span>
            )}
          </p>

          {/* Import replaces, it never merges — a session whose day/session
              label matches one that already exists lands on that session's
              real id and its current items are deleted and replaced by
              what's parsed here. Previously unstated; this is the real
              consequence, not a hedge. */}
          {sessionVerdicts && sessionVerdicts.some((v) => v.replaces) && (
            <div className="rounded-panel border border-status-orange/30 bg-status-orange/10 px-4 py-3 flex flex-col gap-1.5">
              <p className="text-console-sm text-status-orange font-medium">This replaces existing sessions</p>
              <ul className="text-console-meta text-status-orange flex flex-col gap-0.5">
                {sessionVerdicts
                  .filter((v) => v.replaces)
                  .map((v) => (
                    <li key={v.session.id}>
                      &ldquo;{v.session.day_label} • {v.session.session_label}&rdquo;, its current items are deleted
                      and replaced with {v.itemCount} from this file.
                    </li>
                  ))}
              </ul>
            </div>
          )}

          {preview.errors.length > 0 && (
            <ul className="text-console-meta text-status-red flex flex-col gap-1 max-h-40 overflow-y-auto">
              {preview.errors.map((e) => (
                <li key={e.index}>{describeRowError(e)}</li>
              ))}
            </ul>
          )}

          {/* Report finding #9 — Preview previously showed only aggregate
              counts, so committing an import was still a leap of faith
              about what would actually land in the cue sheet. Now shows
              the real mapped rows — exactly what Confirm Import will
              create — grouped by the session they'll land in. */}
          <div className="max-h-80 overflow-y-auto rounded-panel border border-line-soft">
            {preview.sessions.map((session) => (
              <div key={session.id}>
                <div className="sticky top-0 bg-raised px-3 py-1.5 text-console-meta text-muted-2 uppercase tracking-wide border-b border-line-soft">
                  {session.day_label} • {session.session_label}
                </div>
                <table className="w-full text-console-sm">
                  <thead>
                    <tr className="text-console-meta text-muted-2 text-left">
                      <th className="px-3 py-1.5 font-normal">#</th>
                      <th className="px-3 py-1.5 font-normal">Item</th>
                      <th className="px-3 py-1.5 font-normal">Presenter</th>
                      <th className="px-3 py-1.5 font-normal">Duration</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.programs
                      .filter((p) => p.session_id === session.id)
                      .map((p, i) => (
                        <tr key={i} className="border-t border-line-soft">
                          <td className="px-3 py-1.5 text-muted-2">{p.sort_order}</td>
                          <td className="px-3 py-1.5 text-primary">
                            {p.name}
                            {p.type === "break" && <span className="text-muted-2"> (break)</span>}
                          </td>
                          <td className="px-3 py-1.5 text-muted">{p.presenter ?? "—"}</td>
                          <td className="px-3 py-1.5 text-muted tabular-nums">{p.duration ? `${p.duration}m` : "—"}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>

          {freshAck.required && (
            <Checkbox
              checked={freshAck.given}
              onChange={(given) => setFreshAck({ required: true, given })}
              label={
                sessionVerdicts && sessionVerdicts.some((v) => v.replaces)
                  ? `I understand this is a new import and replaces what ${sessionVerdicts.filter((v) => v.replaces).length === 1 ? "that session holds" : "those sessions hold"} right now.`
                  : "I understand this is a new import, separate from the one I stopped tracking."
              }
            />
          )}

          <ImportAttemptCard
            state={attemptState}
            eventId={eventId}
            lockedWhat="The file and the preview"
            onCheck={() => void attempt.reconcile()}
            onStopTracking={() => {
              attempt.abandon();
              setFreshAck({ required: true, given: false });
            }}
            onDismissNotice={attempt.dismissNotice}
          />

          {!locked && (
            <div className="flex items-center gap-3">
              <Button variant="primary" onClick={handleConfirm} disabled={preview.errors.length > 0 || (freshAck.required && !freshAck.given)} loading={busy}>
                Confirm import
              </Button>
              <Button variant="ghost" onClick={onCancel} disabled={busy}>
                Cancel
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
