"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ImportDone } from "@/lib/cue-sheet-import-result";
import { buildReplaceSheet } from "@/lib/import/build";
import { ImportAttemptController, type ReadResult } from "@/lib/import/import-attempt";
import { ImportAttemptCard } from "@/components/cue-sheet/import-attempt-card";
import { sessionBackupUrl } from "@/lib/import/links";
import { convertRows, type TimeStyle } from "@/lib/import/convert";
import { applyMappingFile, emptyMapping, mappingProblems, serializeMapping, suggestMapping, TARGETS, type Mapping, type TargetKey } from "@/lib/import/mapping";
import { applicability, planImport, type BlankPolicy, type ImportMode, type PlannedRow } from "@/lib/import/plan";
import { parseDelimited, type Delimiter } from "@/lib/import/tabular";
import type { Session } from "@/lib/types";
import { cn } from "@/lib/utils";

// CSV / pasted-table import (inventory KF-083, 084, 088, 094 in part).
// Same two-step shape as the Excel import: read and map, preview exactly what
// would happen, then confirm. Nothing is written until Confirm, the original
// text and the operator's corrections are kept through every failure, and the
// write itself is the established "replace a session" contract (the server
// re-validates; it never trusts this preview).

export interface CsvImportApi {
  /** POST the exact serialized body. The caller owns the deadline. */
  post(url: string, body: string, signal: AbortSignal): Promise<Response>;
  /** Read-only GET. */
  get(url: string, signal: AbortSignal): Promise<Response>;
}
export const defaultCsvApi: CsvImportApi = {
  post: (url, body, signal) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal }),
  get: (url, signal) => fetch(url, { signal }),
};

const NEW_SESSION = "__new__";
const MAX_ROWS_SHOWN = 200;
const DELIMITER_LABEL: Record<Delimiter, string> = { ",": "comma", ";": "semicolon", "\t": "tab" };

export function CsvImportPanel({
  eventId,
  eventName,
  sessions,
  defaultSessionId,
  onDone,
  onCancel,
  onLateSuccess = () => {},
  onLeftUnresolved = () => {},
  onBusyChange,
  api = defaultCsvApi,
}: {
  eventId: string;
  eventName: string;
  sessions: Session[];
  defaultSessionId: string | null;
  onDone: (done: ImportDone) => void;
  onCancel: () => void;
  /** An abandoned attempt turned out to have been applied: refresh, nothing else. */
  onLateSuccess?: () => void;
  /** The panel closed while an attempt was unresolved. */
  onLeftUnresolved?: (text: string) => void;
  /** True while an import attempt is open (sending or unresolved). The page uses it to keep the other import methods from running over it. */
  onBusyChange?: (busy: boolean) => void;
  api?: CsvImportApi;
}) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [delimiterChoice, setDelimiterChoice] = useState<"auto" | Delimiter>("auto");
  const [mappingOverride, setMappingOverride] = useState<{ headersKey: string; mapping: Mapping } | null>(null);
  const [mappingNotes, setMappingNotes] = useState<string[]>([]);
  const [timeStyle, setTimeStyle] = useState<TimeStyle>("strict");
  const [mode, setMode] = useState<ImportMode>("replace");
  const [blankCells, setBlankCells] = useState<BlankPolicy>("keep");
  const [destinationId, setDestinationId] = useState<string>(defaultSessionId && sessions.some((s) => s.id === defaultSessionId) ? defaultSessionId : (sessions[0]?.id ?? NEW_SESSION));
  const [newDay, setNewDay] = useState("");
  const [newSession, setNewSession] = useState("");
  const [fileSessionKey, setFileSessionKey] = useState<string>("");
  // Corrections: `drafts` is what the operator is typing (it never affects validation);
  // `corrections` is what has been committed (Enter, leaving the field, or Apply).
  const [corrections, setCorrections] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [acceptSubset, setAcceptSubset] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  // One controller owns the destructive write's lifecycle (lib/import/import-attempt.ts).
  const [attempt] = useState(
    () =>
      new ImportAttemptController({
        post: async (body, signal) => {
          const res = await api.post("/api/cue-sheet/import", body, signal);
          return { status: res.status, text: await res.text() }; // the same deadline covers the body
        },
        readSession: async (sessionId, signal): Promise<ReadResult> => {
          const res = await api.get(`/api/programs?${new URLSearchParams({ eventId, sessionId }).toString()}`, signal);
          const data = (await res.json().catch(() => null)) as { ok?: boolean; programs?: unknown } | null;
          if (!res.ok || !data || data.ok === false || !Array.isArray(data.programs)) return { ok: false };
          return { ok: true, rows: data.programs as Extract<ReadResult, { ok: true }>["rows"] };
        },
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        onDone: () => {},
        onLateSuccess: () => {},
        onLeftUnresolved: () => {},
      })
  );
  const attemptState = useSyncExternalStore(attempt.subscribe, attempt.getState, attempt.getState);
  const locked = attemptState.phase !== "idle";
  useEffect(() => {
    attempt.bind({ onDone, onLateSuccess, onLeftUnresolved });
  });
  useEffect(() => {
    onBusyChange?.(locked);
    return () => onBusyChange?.(false);
  }, [locked, onBusyChange]);
  useEffect(() => {
    attempt.activate();
    return () => attempt.dispose();
  }, [attempt]);

  const table = useMemo(() => (text.trim() === "" ? null : parseDelimited(text, delimiterChoice === "auto" ? undefined : delimiterChoice)), [text, delimiterChoice]);
  const headers = useMemo(() => (table?.ok ? table.header.cells : []), [table]);
  const headersKey = headers.join("\u0000");
  const mapping: Mapping = useMemo(
    () => (mappingOverride && mappingOverride.headersKey === headersKey ? mappingOverride.mapping : headers.length ? suggestMapping(headers) : emptyMapping()),
    [mappingOverride, headersKey, headers]
  );
  const problems = useMemo(() => (headers.length ? mappingProblems(mapping, headers) : []), [mapping, headers]);
  const mappingErrors = problems.filter((p) => p.severity === "error");

  const converted = useMemo(
    () => (table?.ok && mappingErrors.length === 0 ? convertRows(table.rows, table.issues, mapping, { timeStyle, overrides: corrections }) : null),
    [table, mapping, mappingErrors.length, timeStyle, corrections]
  );
  const destination = destinationId === NEW_SESSION ? null : (sessions.find((s) => s.id === destinationId) ?? null);
  const fileSessionsList = useMemo(() => {
    if (!converted) return [];
    const m = new Map<string, { day: string; session: string; rows: number }>();
    for (const r of converted) {
      if (r.blank || r.day === null || r.session === null) continue;
      const k = `${r.day}\u0000${r.session}`;
      const e = m.get(k) ?? { day: r.day, session: r.session, rows: 0 };
      e.rows++;
      m.set(k, e);
    }
    return [...m.entries()].map(([key, v]) => ({ key, ...v }));
  }, [converted]);
  const chosenFileSession = fileSessionsList.find((s) => s.key === fileSessionKey) ?? null;

  const plan = useMemo(
    () =>
      converted
        ? planImport({
            rows: converted,
            mode,
            blankCells,
            destination,
            otherSessions: sessions.filter((s) => s.id !== destination?.id),
            fileSession: chosenFileSession ? { day: chosenFileSession.day, session: chosenFileSession.session } : null,
          })
        : null,
    [converted, mode, blankCells, destination, sessions, chosenFileSession]
  );
  const verdict = plan ? applicability(plan, { acceptSubset }) : null;
  const sameLabels = destination === null ? sessions.find((x) => x.dayLabel.trim().toLowerCase() === newDay.trim().toLowerCase() && x.sessionLabel.trim().toLowerCase() === newSession.trim().toLowerCase()) : undefined;
  const newSessionValid = destination !== null || (newDay.trim() !== "" && newSession.trim() !== "" && !sameLabels);
  const destLabel = destination ? `${destination.dayLabel} • ${destination.sessionLabel}` : `${newDay.trim() || "(day)"} • ${newSession.trim() || "(session)"} (new)`;

  async function readFile(file: File | null) {
    if (!file) return;
    setReadError(null);
    try {
      setText(await file.text());
      setFileName(file.name);
      setCorrections({});
      setDrafts({});
      setAcceptSubset(false);
      setUnderstood(false);
      setReadError(null);
    } catch {
      setReadError("Couldn't read that file. Paste its contents instead, or try another file.");
    }
  }

  function setColumn(key: TargetKey, value: string) {
    const next: Mapping = { ...mapping, [key]: value === "" ? null : Number(value) };
    setMappingOverride({ headersKey, mapping: next });
  }

  async function loadMappingFile(file: File | null) {
    if (!file || !headers.length) return;
    const result = applyMappingFile(await file.text(), headers);
    if (!result.ok) {
      setMappingNotes([result.error]);
      return;
    }
    setMappingOverride({ headersKey, mapping: result.mapping });
    setMappingNotes(result.notes.length ? result.notes : ["Mapping applied."]);
  }

  function saveMappingFile() {
    const blob = new Blob([serializeMapping(mapping, headers)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "kramflow-import-mapping.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  /** Freeze everything that will be sent, then hand it to the attempt controller. */
  function confirm() {
    if (!plan || !verdict?.canApply || !newSessionValid || attempt.busy || hasPending) return;
    const sheet = buildReplaceSheet(plan, {
      existing: destination,
      dayLabel: newDay.trim(),
      sessionLabel: newSession.trim(),
      eventName,
      sortOrder: destination ? Math.max(0, sessions.findIndex((s) => s.id === destination.id)) : sessions.length,
      existingSessionIds: sessions.map((s) => s.id),
    });
    attempt.begin({
      eventId,
      sheet,
      destination: { existingId: destination?.id ?? null, label: destLabel, preIds: destination ? destination.items.map((p) => p.id) : null },
    });
  }

  // ---- corrections: a stable editor with an explicit commit --------------------------------
  const correctionEntries = useMemo(() => {
    const keys = new Map<string, { index: number; field: TargetKey; message: string | null; original: string }>();
    for (const r of converted ?? []) {
      for (const i of r.issues) {
        if (i.severity !== "error" || i.field === "row" || i.field === "id") continue;
        const key = `${r.index}:${i.field}`;
        const col = mapping[i.field];
        keys.set(key, { index: r.index, field: i.field, message: i.message, original: col === null ? "" : (r.cells[col] ?? "") });
      }
    }
    for (const key of Object.keys(corrections)) {
      if (keys.has(key)) continue;
      const [idx, field] = [Number(key.split(":")[0]), key.split(":")[1] as TargetKey];
      const col = mapping[field];
      keys.set(key, { index: idx, field, message: null, original: col === null || !table?.ok ? "" : (table.rows[idx]?.cells[col] ?? "") });
    }
    return [...keys.entries()].sort((x, y) => x[1].index - y[1].index || TARGETS.findIndex((t) => t.key === x[1].field) - TARGETS.findIndex((t) => t.key === y[1].field));
  }, [converted, corrections, mapping, table]);
  const hasPending = Object.keys(drafts).some((k) => (drafts[k] ?? "").trim() !== (corrections[k] ?? ""));

  function commitCorrection(key: string) {
    const draft = drafts[key];
    if (draft === undefined) return;
    const value = draft.trim();
    setCorrections((c) => {
      const next = { ...c };
      if (value === "") delete next[key];
      else next[key] = value;
      return next;
    });
    setDrafts((d) => {
      const next = { ...d };
      delete next[key];
      return next;
    });
  }
  function removeCorrection(key: string) {
    setCorrections((c) => {
      const next = { ...c };
      delete next[key];
      return next;
    });
    setDrafts((d) => {
      const next = { ...d };
      delete next[key];
      return next;
    });
  }

  const sampleFor = (col: number | null) => {
    if (col === null || !table?.ok) return "";
    for (const r of table.rows) if ((r.cells[col] ?? "").trim() !== "") return r.cells[col]!.trim().slice(0, 40);
    return "";
  };
  const columnOptions = [{ value: "", label: "Not in the file" }, ...headers.map((h, i) => ({ value: String(i), label: h.trim() === "" ? `(column ${i + 1}, no header)` : h }))];
  const errorRows = plan?.rows.filter((r) => r.action === "error") ?? [];

  return (
    <div className="flex flex-col gap-5">
      {/* While an import attempt is open the inputs are locked: the attempt was frozen when it started, and nothing typed now can change what a retry would send. */}
      <fieldset disabled={locked} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
      <section aria-labelledby="csv-source" className="flex flex-col gap-2">
        <h3 id="csv-source" className="text-console-md text-primary">1. Paste or choose your table</h3>
        <p className="text-console-meta text-muted">
          Paste rows copied from a spreadsheet, or choose a .csv / .tsv / .txt file. The first row must be the column headers. What you paste is read as plain data only; it is never run or followed as instructions.
        </p>
        <Textarea
          aria-label="Pasted table"
          value={text}
          rows={7}
          placeholder={"Item\tStart\tDuration (min)\nWelcome\t9:00 AM\t10"}
          onChange={(e) => {
            setText(e.target.value);
            setFileName(null);
            setCorrections({});
            setDrafts({});
            setAcceptSubset(false);
            setUnderstood(false);
          }}
          className="font-mono"
        />
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
            aria-label="Choose a CSV or text file"
            onChange={(e) => void readFile(e.target.files?.[0] ?? null)}
            className="text-console-sm text-muted file:mr-4 file:h-9 file:px-4 file:rounded-control file:border-0 file:bg-primary file:text-background file:font-medium file:cursor-pointer cursor-pointer"
          />
          {fileName && <span className="text-console-meta text-muted-2">Read {fileName}</span>}
          <label className="flex items-center gap-2 text-console-meta text-muted">
            Separator
            <Select
              value={delimiterChoice}
              onChange={(v) => setDelimiterChoice(v as "auto" | Delimiter)}
              options={[{ value: "auto", label: table?.ok ? `Detect (${DELIMITER_LABEL[table.delimiter]})` : "Detect" }, { value: ",", label: "Comma" }, { value: ";", label: "Semicolon" }, { value: "\t", label: "Tab" }]}
              searchable={false}
              aria-label="Separator"
              className="w-40"
            />
          </label>
        </div>
        {table && !table.ok && (
          <p role="alert" className="text-console-sm text-status-red">
            {table.error} Your text is still here; fix it and the preview updates.
          </p>
        )}
        {readError && <p role="alert" className="text-console-sm text-status-red">{readError}</p>}
      </section>

      {table?.ok && (
        <section aria-labelledby="csv-map" className="flex flex-col gap-3">
          <h3 id="csv-map" className="text-console-md text-primary">2. Check which column is which</h3>
          <p className="text-console-meta text-muted">Columns are matched only when their header text is exactly a known name. Change any choice below. Columns left on “Not in the file” are not imported.</p>
          <div className="overflow-x-auto rounded-panel border border-line-soft">
            <table className="w-full text-console-sm">
              <thead>
                <tr className="text-left text-console-meta text-muted-2">
                  <th className="px-3 py-1.5 font-normal">Field</th>
                  <th className="px-3 py-1.5 font-normal">Column in your file</th>
                  <th className="px-3 py-1.5 font-normal">First value</th>
                </tr>
              </thead>
              <tbody>
                {TARGETS.map((t) => (
                  <tr key={t.key} className="border-t border-line-soft align-top">
                    <td className="px-3 py-1.5 text-primary">
                      {t.label}
                      {t.required && <span className="text-status-red"> *</span>}
                      {t.hint && <span className="block text-console-meta text-muted-2">{t.hint}</span>}
                    </td>
                    <td className="px-3 py-1.5">
                      <Select value={mapping[t.key] === null ? "" : String(mapping[t.key])} onChange={(v) => setColumn(t.key, v)} options={columnOptions} searchable={false} aria-label={`Column for ${t.label}`} className="w-56" />
                    </td>
                    <td className="px-3 py-1.5 text-muted break-words">{sampleFor(mapping[t.key]) || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {problems.length > 0 && (
            <ul className="flex flex-col gap-1" aria-label="Mapping problems">
              {problems.map((p, i) => (
                <li key={i} role={p.severity === "error" ? "alert" : undefined} className={cn("text-console-meta", p.severity === "error" ? "text-status-red" : "text-muted")}>
                  {p.message}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" size="sm" onClick={saveMappingFile}>Save this mapping to a file</Button>
            <label className="flex items-center gap-2 text-console-meta text-muted">
              Apply a saved mapping
              <input type="file" accept="application/json,.json" aria-label="Apply a saved mapping file" onChange={(e) => void loadMappingFile(e.target.files?.[0] ?? null)} className="text-console-meta" />
            </label>
          </div>
          <p className="text-console-meta text-muted-2">A mapping file is a small file you keep and reuse. It is not shared with other people on the event.</p>
          {mappingNotes.length > 0 && (
            <ul role="status" className="text-console-meta text-muted flex flex-col gap-0.5">
              {mappingNotes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          )}
        </section>
      )}

      {table?.ok && mappingErrors.length === 0 && (
        <section aria-labelledby="csv-opts" className="flex flex-col gap-3">
          <h3 id="csv-opts" className="text-console-md text-primary">3. Where it goes and how</h3>
          <div className="flex flex-wrap gap-4">
            <label className="flex flex-col gap-1 text-console-meta text-muted">
              Destination session
              <Select
                value={destinationId}
                onChange={setDestinationId}
                options={[...sessions.map((s) => ({ value: s.id, label: `${s.dayLabel} • ${s.sessionLabel}` })), { value: NEW_SESSION, label: "A new session…" }]}
                searchable={false}
                aria-label="Destination session"
                className="w-64"
              />
            </label>
            {destinationId === NEW_SESSION && (
              <>
                <label className="flex flex-col gap-1 text-console-meta text-muted">Day<Input value={newDay} onChange={(e) => setNewDay(e.target.value)} placeholder="Day 1" className="w-40" /></label>
                <label className="flex flex-col gap-1 text-console-meta text-muted">Session<Input value={newSession} onChange={(e) => setNewSession(e.target.value)} placeholder="Morning" className="w-40" /></label>
              </>
            )}
            <label className="flex flex-col gap-1 text-console-meta text-muted">
              Times with no AM/PM
              <Select value={timeStyle} onChange={(v) => setTimeStyle(v as TimeStyle)} options={[{ value: "strict", label: "Tell me which (default)" }, { value: "24h", label: "Read as 24-hour" }]} searchable={false} aria-label="Times with no AM or PM" className="w-52" />
            </label>
          </div>
          {fileSessionsList.length > 1 && (
            <label className="flex flex-col gap-1 text-console-meta text-muted">
              Your file lists {fileSessionsList.length} sessions. Which one is this import for?
              <Select
                value={fileSessionKey}
                onChange={setFileSessionKey}
                options={[{ value: "", label: "Choose…" }, ...fileSessionsList.map((s) => ({ value: s.key, label: `${s.day} • ${s.session} (${s.rows} rows)` }))]}
                searchable={false}
                aria-label="Session in the file"
                className="w-72"
              />
            </label>
          )}
          <fieldset className="flex flex-col gap-2">
            <legend className="text-console-label text-muted-2">What should happen to the session’s current cues?</legend>
            <label className="flex items-start gap-2 text-console-sm">
              <input type="radio" name="csv-mode" checked={mode === "replace"} onChange={() => setMode("replace")} className="mt-1" />
              <span><span className="text-primary">Replace the session.</span> <span className="text-muted">Its current cues are deleted and the rows below become the session. Every cue gets a new ID.</span></span>
            </label>
            <label className="flex items-start gap-2 text-console-sm">
              <input type="radio" name="csv-mode" checked={mode === "merge"} onChange={() => setMode("merge")} className="mt-1" />
              <span><span className="text-primary">Update by Cue ID and add new cues (preview only).</span> <span className="text-muted">Keeps IDs and every cue the file does not mention. Can be previewed now; it cannot be applied until the database function for it is installed.</span></span>
            </label>
            {mode === "merge" && (
              <label className="flex flex-col gap-1 pl-6 text-console-meta text-muted">
                Empty cells in mapped columns
                <Select value={blankCells} onChange={(v) => setBlankCells(v as BlankPolicy)} options={[{ value: "keep", label: "Keep the cue’s current value (default)" }, { value: "clear", label: "Clear the value" }]} searchable={false} aria-label="Empty cells" className="w-72" />
              </label>
            )}
          </fieldset>
        </section>
      )}

      {plan && mappingErrors.length === 0 && (
        <section aria-labelledby="csv-preview" className="flex flex-col gap-3">
          <h3 id="csv-preview" className="text-console-md text-primary">4. Review before anything is written</h3>
          <p className="text-console-sm text-primary" role="status">
            Into <strong>{destLabel}</strong>: {plan.counts.create} to {mode === "replace" ? "import" : "add"}
            {mode === "merge" && `, ${plan.counts.update} to update, ${plan.counts.unchanged} unchanged`}, {plan.counts.error} with errors, {plan.counts.ignored} ignored
            {plan.counts.possibleDuplicates > 0 && `, ${plan.counts.possibleDuplicates} possible duplicate${plan.counts.possibleDuplicates === 1 ? "" : "s"}`}.
          </p>
          <p className="text-console-meta text-muted">
            {mode === "replace" && destination ? `The ${plan.willDelete} current cue${plan.willDelete === 1 ? "" : "s"} in this session will be deleted. ` : ""}
            {mode === "merge" ? `${plan.untouchedByFile} cue${plan.untouchedByFile === 1 ? "" : "s"} the file does not mention will be left exactly as they are. Local-only details (auditorium, calculated times, anything in a column you did not map) are never changed. ` : ""}
            {plan.counts.ignored > 0 ? "Ignored rows are blank, or belong to a different session in your file. " : ""}
          </p>

          {plan.needsSessionChoice && <p role="alert" className="text-console-sm text-status-red">Choose which session in your file to import. Nothing can be applied until you do.</p>}

          {errorRows.length > 0 && (
            <div className="flex flex-col gap-2 rounded-panel border border-status-red/30 p-3" aria-label="Rows with errors">
              <p className="text-console-sm text-status-red">
                {errorRows.length} {errorRows.length === 1 ? "row has" : "rows have"} errors and will NOT be imported unless fixed. Correct a value below (your original text is not changed), or fix it in the text above.
              </p>
              <ul className="flex flex-col gap-2">
                {errorRows.map((r) => (
                  <li key={r.index} className="flex flex-col text-console-meta">
                    <span className="text-primary">Row {r.index + 1} (line {r.line}){converted?.[r.index]?.cells[mapping.name ?? -1] ? `: ${converted[r.index].cells[mapping.name!]}` : ""}</span>
                    {r.issues.filter((i) => i.severity === "error").map((i, k) => (
                      <span key={k} className="text-status-red">{i.field === "row" ? "Row" : (TARGETS.find((t) => t.key === i.field)?.label ?? i.field)}: {i.message}</span>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {correctionEntries.length > 0 && (
            <div className="flex flex-col gap-2 rounded-panel border border-line-soft p-3" aria-label="Corrections">
              <p className="text-console-sm text-primary">Corrections</p>
              <p className="text-console-meta text-muted">Type a corrected value, then press Enter or choose Apply. Nothing is checked until you apply, so you can type freely. Applied corrections stay here so you can change or remove them.</p>
              <ul className="flex flex-col gap-3">
                {correctionEntries.map(([key, e]) => {
                  const label = TARGETS.find((t) => t.key === e.field)?.label ?? e.field;
                  const shown = drafts[key] ?? corrections[key] ?? "";
                  const pending = drafts[key] !== undefined && drafts[key].trim() !== (corrections[key] ?? "");
                  return (
                    <li key={key} className="flex flex-col gap-1 text-console-meta" data-correction={key}>
                      <span className="text-primary">Row {e.index + 1}: {label} <span className="text-muted-2">(the file says “{e.original || "(empty)"}”)</span></span>
                      <span className="flex flex-wrap items-center gap-2">
                        <Input
                          aria-label={`Correct ${label} for row ${e.index + 1}`}
                          value={shown}
                          placeholder="Corrected value"
                          onChange={(ev) => setDrafts((d) => ({ ...d, [key]: ev.target.value }))}
                          onKeyDown={(ev) => {
                            if (ev.key === "Enter") {
                              ev.preventDefault();
                              commitCorrection(key);
                            }
                          }}
                          onBlur={() => commitCorrection(key)}
                          className="w-44"
                        />
                        <Button variant="secondary" size="sm" onClick={() => commitCorrection(key)} disabled={!pending}>Apply</Button>
                        <Button variant="ghost" size="sm" onClick={() => removeCorrection(key)} disabled={corrections[key] === undefined && drafts[key] === undefined}>Remove</Button>
                      </span>
                      {pending ? (
                        <span className="text-status-orange">Not applied yet.</span>
                      ) : e.message ? (
                        <span className="text-status-red">{e.message}</span>
                      ) : corrections[key] !== undefined ? (
                        <span className="text-muted">Applied: “{corrections[key]}”.</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="max-h-80 overflow-auto rounded-panel border border-line-soft">
            <table className="w-full text-console-sm" aria-label="Import preview">
              <thead>
                <tr className="text-left text-console-meta text-muted-2">
                  <th className="px-3 py-1.5 font-normal">Row</th>
                  <th className="px-3 py-1.5 font-normal">What happens</th>
                  <th className="px-3 py-1.5 font-normal">Item</th>
                  <th className="px-3 py-1.5 font-normal">Start</th>
                  <th className="px-3 py-1.5 font-normal">Dur.</th>
                </tr>
              </thead>
              <tbody>
                {plan.rows.slice(0, MAX_ROWS_SHOWN).map((r) => (
                  <PreviewRow key={r.index} row={r} />
                ))}
              </tbody>
            </table>
            {plan.rows.length > MAX_ROWS_SHOWN && <p className="px-3 py-2 text-console-meta text-muted-2">…and {plan.rows.length - MAX_ROWS_SHOWN} more rows. Errors are always listed above.</p>}
          </div>

          <div className="rounded-panel border border-status-orange/30 bg-status-orange/10 px-4 py-3 text-console-meta text-status-orange flex flex-col gap-1" aria-label="What cannot be undone">
            <p className="font-medium">Before you confirm: undo</p>
            <p>There is no Undo after an import. {destination ? "Download the current session first if you may need it back." : "This creates a new session."} Issued versions of the plan are never changed by an import.</p>
            <p>The import is written by one database function that is built to apply everything or nothing, so a failure should leave the session as it was. This has not been verified against a live database here, so after any failure check the session before trying again.</p>
            {destination && (
              <p>
                <a className="underline underline-offset-2" href={sessionBackupUrl(eventId, destination.id)} download>
                  Download the current session as CSV
                </a>
              </p>
            )}
          </div>

          {plan.counts.error > 0 && plan.counts.create > 0 && mode === "replace" && (
            <Checkbox checked={acceptSubset} onChange={setAcceptSubset} label={`Import only the ${plan.counts.create} valid ${plan.counts.create === 1 ? "row" : "rows"}. The ${plan.counts.error} with errors will not be imported (they stay in the text above).`} />
          )}
          {mode === "replace" && <Checkbox checked={understood} onChange={setUnderstood} label={destination ? `I understand this replaces the ${plan.willDelete} cue${plan.willDelete === 1 ? "" : "s"} now in ${destLabel}.` : "I understand this creates a new session."} />}
          {!newSessionValid && (
            <p role="alert" className="text-console-meta text-status-red">
              {sameLabels ? `A session called “${sameLabels.dayLabel} • ${sameLabels.sessionLabel}” already exists. Choose it as the destination, or give the new session a different name, so this import cannot replace it by accident.` : "Give the new session a day and a name."}
            </p>
          )}
          {verdict && !verdict.canApply && verdict.reason && <p role="status" className="text-console-meta text-muted">{verdict.reason}</p>}
        </section>
      )}
      </fieldset>

      <ImportAttemptCard
        state={attemptState}
        eventId={eventId}
        onCheck={() => void attempt.reconcile()}
        onStopTracking={() => {
          attempt.abandon();
          // A new import after an unresolved one is a new, deliberate task: the replace acknowledgement starts over.
          setUnderstood(false);
          setAcceptSubset(false);
        }}
        onDismissNotice={attempt.dismissNotice}
      />

      {hasPending && <p role="status" className="text-console-meta text-status-orange">You have a correction typed but not applied. Press Enter, or choose Apply, then confirm.</p>}

      {!locked && (
        <div className="flex items-center gap-3">
          <Button variant="primary" onClick={confirm} disabled={!plan || !verdict?.canApply || !newSessionValid || (mode === "replace" && !understood) || hasPending}>
            {mode === "merge" ? "Cannot be applied yet" : "Confirm import"}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

const ACTION_LABEL: Record<PlannedRow["action"], string> = {
  create: "Add",
  update: "Update",
  unchanged: "No change",
  error: "Error: not imported",
  ignored: "Ignored",
};

function PreviewRow({ row }: { row: PlannedRow }) {
  const warnings = row.issues.filter((i) => i.severity === "warning");
  return (
    <tr className="border-t border-line-soft align-top">
      <td className="px-3 py-1.5 text-muted-2 tabular-nums">{row.index + 1}</td>
      <td className="px-3 py-1.5">
        <span className={cn("text-console-meta font-medium", row.action === "error" ? "text-status-red" : row.action === "update" ? "text-status-orange" : "text-muted")}>{ACTION_LABEL[row.action]}</span>
        {row.ignoredReason === "blank" && <span className="block text-console-meta text-muted-2">blank row</span>}
        {row.changes.map((c) => (
          <span key={c.field} className="block text-console-meta text-muted break-words">
            {c.label}: {c.before} → {c.after}
          </span>
        ))}
        {row.possibleDuplicateOf && (
          <span className="block text-console-meta text-status-orange break-words">
            Possible duplicate of {row.possibleDuplicateOf.where === "earlier row" ? `row ${row.possibleDuplicateOf.rowIndex! + 1}` : `the existing cue “${row.possibleDuplicateOf.name}”`}. Not matched, because names alone never match cues.
          </span>
        )}
        {row.notes.map((n, i) => <span key={i} className="block text-console-meta text-muted-2">{n}</span>)}
        {warnings.map((w, i) => <span key={i} className="block text-console-meta text-muted-2">{w.message}</span>)}
      </td>
      <td className="px-3 py-1.5 text-primary break-words">{row.cue?.name ?? "—"}{row.cue?.type === "break" && <span className="text-muted-2"> (break)</span>}</td>
      <td className="px-3 py-1.5 text-muted tabular-nums">{row.cue?.start ?? "—"}</td>
      <td className="px-3 py-1.5 text-muted tabular-nums">{row.cue ? (row.cue.duration ? `${row.cue.duration}m` : "—") : "—"}</td>
    </tr>
  );
}
