"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { FormField } from "@/components/ui/form-field";
import { Disclosure } from "@/components/ui/disclosure";
import { LoadingState } from "@/components/ui/loading-state";
import { ErrorState } from "@/components/ui/error-state";
import { EmptyState } from "@/components/ui/empty-state";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { GroupHeading, SectionHeader } from "@/components/ui/section-header";
import { AttemptsFor, MutationScope } from "@/components/cue-sheet/mutation-context";
import { DEFAULT_CONFIG, alwaysAnswered, arrangeFields, missingRequired, typeLabel, ALWAYS_REQUIRED_KEYS, type FormFieldConfig } from "@/lib/form-config";
import { DEPARTMENT_IDS } from "@/lib/domain/department-lens";
import { GROUPS, LABEL_MAX, changesBetween } from "@/lib/domain/form-contract";
import { FieldRenderer, displayLabel } from "@/components/forms/program-form";
import { FIELDS_ATTEMPT_PREFIX, type FormFieldsApi } from "@/components/forms/use-form-fields";
import { useSessions } from "@/lib/use-sessions";
import type { AuditoriumsApi } from "@/components/forms/use-auditoriums";

const DEPT_LABEL: Record<string, string> = { audio: "Audio", lighting: "Lighting", playback: "Playback", stage: "Stage" };
/** The stable name of a cue field (what it IS), which never changes when its display label does. */
const IDENTITY: Record<string, string> = Object.fromEntries(DEFAULT_CONFIG.map((f) => [f.key, f.key === "name" ? "Cue name" : f.label]));
const identityOf = (key: string) => IDENTITY[key] ?? key;

/** Notices that must stay on the page whichever Settings section is open: a form-fields request with no confirmed answer, and the access-withdrawn warning. */
export function FormFieldNotices({ ws }: { ws: FormFieldsApi }) {
  return (
    <div data-fields-notices className="flex flex-col gap-2 empty:hidden mb-4">
      <MutationScope value={ws.mutations}><AttemptsFor prefix={FIELDS_ATTEMPT_PREFIX} /></MutationScope>
      {ws.denial && <p role="status" className="rounded-panel border border-status-orange/30 px-4 py-3 text-console-sm text-status-orange" data-fields-denial>{ws.denial}</p>}
    </div>
  );
}

const GROUP_OPTIONS = GROUPS.map((g) => ({ value: g, label: g }));
const DEPT_OPTIONS = [{ value: "", label: "None" }, ...DEPARTMENT_IDS.map((d) => ({ value: d, label: DEPT_LABEL[d] }))];

export function FormFieldsPanel({ ws, rooms }: { ws: FormFieldsApi; rooms: AuditoriumsApi }) {
  const [q, setQ] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [group, setGroup] = useState<string>("all");
  const [preview, setPreview] = useState(false);
  const intro = (
    <SectionHeader
      title="Form fields"
      description={<>Choose how each existing field is labelled, grouped and required on this event&apos;s Add cue and Edit cue form. Only the event owner can change it; everyone on the event can read it.</>}
    />
  );
  const explain = (
    <Disclosure data-fields-explain title="What this changes, and what it does not" description="Labels, groups, required fields and department notes. Cue values are never changed." bodyClassName="flex flex-col gap-2 text-console-sm text-muted">
        <p><strong className="text-primary">Label</strong> is the name people see on the form. The field itself (what it is stored as) never changes, so renaming keeps every cue&apos;s value.</p>
        <p><strong className="text-primary">Group</strong>: Production moves a field into the Production section of the form. The other groups are labels only and do not change where a field appears. A required field is always shown near the top.</p>
        <p><strong className="text-primary">Required</strong>: a cue can&apos;t be added or saved from the cue form while the field is blank. Text is blank when empty; a yes/no answer and 0 minutes count as answered. A field a visibility rule hides is never required. This applies to the Add cue and Edit cue form and to the server for those two saves. It does not apply to Excel import, bulk changes, moving or duplicating cues, or cues that already exist, and it is not a database rule.</p>
        <p><strong className="text-primary">Department note</strong> is a classification note stored with the field. It does not route work, change who can edit a cue, change readiness ownership, or change a cue&apos;s room.</p>
        <p><strong className="text-primary">Not changed here:</strong> existing cue values (changing or resetting the fields never deletes them), adding or deleting fields, the order of fields, or which choices a list offers.</p>
    </Disclosure>
  );

  if (ws.load === "loading") return <div className="flex flex-col gap-4" data-fields-state="loading">{intro}<LoadingState title="Loading the form fields…" className="items-start px-0 py-3 text-left" /></div>;
  if (ws.load === "failed") {
    const denied = ws.failure?.kind === "denied" || ws.failure?.kind === "missing";
    return (
      <div className="flex flex-col gap-4" data-fields-state="failed">
        {intro}
        <ErrorState
          title={denied ? "The form fields can't be shown." : "Couldn't read the form fields."}
          body={`${ws.failure?.message ?? ""} ${denied ? "" : "That is not the same as the standard fields, so nothing is shown or editable."}`.trim()}
          onRetry={ws.busy ? undefined : ws.refresh}
          retryLabel="Try again"
          className="py-6"
        />
      </div>
    );
  }
  if (ws.invalid) {
    return (
      <div className="flex flex-col gap-4" data-fields-state="invalid">
        {intro}
        <div role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-fields-invalid>
          <p className="font-medium">This event&apos;s saved form fields can&apos;t be used.</p>
          <p className="mt-1 text-muted">The stored definition does not follow the rules the cue form needs, so the Add cue and Edit cue forms will not open from it. Nothing was changed.</p>
          <ul className="mt-2 list-disc pl-5 text-muted">{ws.invalid.problems.slice(0, 6).map((p, i) => <li key={i}>{p.message}</li>)}</ul>
          {ws.isOwner ? <p className="mt-2 text-muted">To recover, use the standard fields. Cue values are not touched.</p> : <p className="mt-2 text-muted">Ask the event owner to fix this.</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={ws.refresh} loading={ws.busy}>Read again</Button>
            {ws.isOwner && <Button size="sm" variant="ghost" disabled={!ws.canReset} onClick={ws.askReset}>Use the standard fields</Button>}
          </div>
        </div>
        <ConfirmDialog open={ws.ask === "reset"} title="Use the standard fields?" description="This replaces the stored fields that can't be read with the standard fields. Existing cues keep every value they have." confirmLabel="Use the standard fields" tone="danger" onConfirm={() => void ws.confirmReset()} onCancel={ws.cancelReset} />
        {ws.note && <p role={ws.note.ok ? "status" : "alert"} className={`text-console-sm ${ws.note.ok ? "text-status-green" : "text-status-red"}`} data-fields-note>{ws.note.text}</p>}
      </div>
    );
  }
  const draft = ws.draft!;
  const base = ws.base!;
  const readOnly = !ws.isOwner;
  const changedKeys = new Set(ws.changes.map((c) => c.key));
  const changeOf = new Map(ws.changes.map((c) => [c.key, c]));
  const needle = q.trim().toLowerCase();
  const matches = (f: FormFieldConfig) =>
    (group === "all" || f.group === group) &&
    (!onlyChanged || changedKeys.has(f.key)) &&
    (!needle || f.label.toLowerCase().includes(needle) || identityOf(f.key).toLowerCase().includes(needle) || f.key.toLowerCase().includes(needle));
  const hasProblem = (f: FormFieldConfig) => !!ws.labelErrors[f.key];
  const shown = draft.filter((f) => matches(f) || hasProblem(f));
  const hiddenProblems = draft.filter((f) => hasProblem(f) && !matches(f)).length;
  const filtered = needle !== "" || onlyChanged || group !== "all";
  const dupe = (f: FormFieldConfig) => {
    const same = ws.duplicates.get(f.label.trim().toLowerCase());
    return same && same.length > 1 ? same.filter((k) => k !== f.key).map(identityOf) : null;
  };
  const customCount = base.kind === "custom" ? changesBetween(DEFAULT_CONFIG, base.fields, (f) => f.key).length : 0;

  return (
    <div className="flex flex-col gap-4" data-form-fields data-fields-state="ready" data-fields-readonly={readOnly ? "" : undefined}>
      {intro}
      {explain}
      <p className="text-console-sm text-muted" data-fields-status>
        {base.kind === "custom" ? <>This event uses <strong className="text-primary">custom fields, version {base.version ?? "not numbered"}</strong> ({customCount} {customCount === 1 ? "field differs" : "fields differ"} from the standard fields).</> : <>This event uses the <strong className="text-primary">standard fields</strong>.</>}
        {readOnly ? <> <Badge className="ml-1 align-middle">Read only</Badge> You can read them here; only the event owner can change them.</> : ` Labels are up to ${LABEL_MAX} characters. A department note is a classification only: it does not route work or change who can edit.`}
      </p>
      {ws.stale && (
        <p role="status" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-fields-stale>
          {ws.stale} <button type="button" className="underline underline-offset-2" onClick={ws.refresh}>Refresh</button>
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3" role="search" aria-label="Filter the fields">
        <FormField label="Find a field" className="min-w-0 flex-1 basis-48">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. presenter" aria-label="Find a field" />
        </FormField>
        <FormField label="Group" className="w-40 max-w-full">
          <Select value={group} onChange={setGroup} options={[{ value: "all", label: "All groups" }, ...GROUP_OPTIONS]} searchable={false} aria-label="Show group" />
        </FormField>
        {!readOnly && <Checkbox label="Changed only" checked={onlyChanged} onChange={setOnlyChanged} className="min-h-9" />}
      </div>
      <p className="text-console-meta text-muted-2" role="status" aria-live="polite" data-fields-count>
        {filtered ? `Showing ${shown.length} of ${draft.length} fields. ` : `${draft.length} fields. `}
        {!readOnly && <span data-changed-count>{ws.changes.length === 0 ? "No unsaved changes." : `${ws.changes.length} ${ws.changes.length === 1 ? "field" : "fields"} changed, not saved.`}</span>}
        {!readOnly && ws.changes.length > 0 && <> <button type="button" className="underline underline-offset-2 text-primary rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" onClick={() => document.getElementById("ff-changes")?.focus()} data-go-save>Review and save</button></>}
        {hiddenProblems > 0 && <span className="text-status-red"> {hiddenProblems} with a problem {hiddenProblems === 1 ? "is" : "are"} shown even though the filter would hide {hiddenProblems === 1 ? "it" : "them"}.</span>}
      </p>

      {shown.length === 0 && <div data-fields-empty><EmptyState title="No field matches." body="The filter hides every field. Nothing was removed." action={<Button size="sm" variant="secondary" onClick={() => { setQ(""); setGroup("all"); setOnlyChanged(false); }}>Clear the filter</Button>} className="py-8" /></div>}
      {GROUPS.map((g) => {
        const inGroup = shown.filter((f) => f.group === g);
        if (inGroup.length === 0) return null;
        return (
          <section key={g} aria-labelledby={`grp-${g}`} data-fields-group={g} className="flex flex-col gap-3">
            <GroupHeading id={`grp-${g}`}>{g} <span className="text-console-meta text-muted-2">({inGroup.length})</span></GroupHeading>
            <ul className="flex flex-col border-t border-line-soft">
              {inGroup.map((f) => {
                const locked = alwaysAnswered(f);
                const ref = f.referenceTo;
                const ch = changeOf.get(f.key);
                const dup = dupe(f);
                const err = ws.labelErrors[f.key];
                return (
                  <li key={f.key} className="border-b border-line-soft py-3" data-field={f.key} data-changed={ch ? "" : undefined}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <h4 className="text-console-sm font-medium text-primary">{identityOf(f.key)}</h4>
                      <span className="text-console-meta text-muted-2">{typeLabel(f)}{ref ? ", chosen from a list" : ""}{ch ? <span className="text-status-orange"> · changed</span> : ""}</span>
                    </div>
                    {readOnly ? (
                      <dl className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1 text-console-sm sm:grid-cols-4 [&>*]:min-w-0">
                        <div><dt className="text-console-meta text-muted-2">Label</dt><dd className="break-words text-primary">{f.label}</dd></div>
                        <div><dt className="text-console-meta text-muted-2">Group</dt><dd className="text-primary">{f.group}</dd></div>
                        <div><dt className="text-console-meta text-muted-2">Department note</dt><dd className="text-primary">{f.departmentId ? DEPT_LABEL[f.departmentId] : "None"}</dd></div>
                        <div><dt className="text-console-meta text-muted-2">Required</dt><dd className="text-primary">{f.required ? "Yes" : "No"}</dd></div>
                      </dl>
                    ) : (
                      <div className="mt-2 flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_8.5rem_8.5rem_10rem] lg:items-start [&>*]:min-w-0">
                        {/* Phone: label, then Group and Department note side by side (they re-stack when the text is enlarged: the column minimum is in rem), then Required. From 1024px one row of four. */}
                        <FormField label="Label" hint={f.label.trim() !== identityOf(f.key) && f.key !== "name" ? `Shown instead of “${identityOf(f.key)}”.` : undefined}>
                          <Input value={f.label} onChange={(e) => ws.edit(f.key, { label: e.target.value })} aria-invalid={!!err} aria-describedby={err ? `err-${f.key}` : undefined} />
                        </FormField>
                        <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] items-start gap-3 lg:contents [&>*]:min-w-0">
                        <FormField label="Group">
                          <Select value={f.group} onChange={(v) => ws.edit(f.key, { group: v as FormFieldConfig["group"] })} options={GROUP_OPTIONS} searchable={false} />
                        </FormField>
                        <FormField label="Department note">
                          <Select value={f.departmentId ?? ""} onChange={(v) => ws.edit(f.key, { departmentId: (v || undefined) as FormFieldConfig["departmentId"] })} options={DEPT_OPTIONS} searchable={false} />
                        </FormField>
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <span aria-hidden="true" className="invisible hidden text-console-meta lg:block">Required</span>
                          <Checkbox label="Required" checked={f.required} disabled={locked} describedBy={locked ? `why-${f.key}` : undefined} onChange={(v) => ws.edit(f.key, { required: v })} labelClassName="text-console-sm text-primary" className="min-h-9" />
                          {locked && <span id={`why-${f.key}`} className="text-console-meta text-muted-2">{ALWAYS_REQUIRED_KEYS.has(f.key) ? "Always required: a cue can't be saved without it." : "Always has an answer, so requiring it changes nothing."}</span>}
                        </div>
                      </div>
                    )}
                    {err && <p id={`err-${f.key}`} role="alert" className="mt-2 text-console-sm text-status-red" data-field-error>{err}</p>}
                    {dup && dup.length > 0 && <p className="mt-2 text-console-meta text-status-orange" data-dup-label>Same label as {dup.join(", ")}. They stay separate fields, but people filling the form will not be able to tell them apart.</p>}
                    {ch && <ul className="mt-2 list-disc pl-5 text-console-meta text-muted" data-field-changes>{ch.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      {ws.conflict && <ConflictView ws={ws} />}

      {!readOnly && (
        <section id="ff-changes" tabIndex={-1} aria-label="What will change" className="scroll-mt-24 focus:outline-none focus:ring-2 focus:ring-accent rounded-panel border border-line-soft px-4 py-3 text-console-sm text-muted" data-form-diff>
          {ws.changes.length === 0 ? <p>No changes to save.</p> : (
            <>
              <p>Saving makes <strong className="text-primary">version {ws.next}</strong> with {ws.changes.length} {ws.changes.length === 1 ? "field" : "fields"} changed. Existing cues keep their values.</p>
              <ul className="mt-1 list-disc pl-5">{ws.changes.map((c) => <li key={c.key}><strong className="text-primary">{identityOf(c.key)}</strong>: {c.lines.join(" ")}</li>)}</ul>
            </>
          )}
          {Object.keys(ws.labelErrors).length > 0 && <p role="alert" className="mt-1 text-status-red">Fix the label problems above before saving.</p>}
        </section>
      )}

      <div className="flex flex-wrap gap-2">
        {!readOnly && <Button size="sm" variant="primary" disabled={!ws.canSave} aria-describedby="why-ff-save" onClick={() => void ws.save()}>Save fields</Button>}
        <Button size="sm" variant="secondary" aria-expanded={preview} onClick={() => setPreview((p) => !p)}>{preview ? "Hide the preview" : "Preview cue form"}</Button>
        {!readOnly && <Button size="sm" variant="ghost" disabled={!ws.dirty || !!ws.conflict} onClick={ws.revert}>Revert unsaved changes</Button>}
        {!readOnly && <Button size="sm" variant="ghost" disabled={!ws.canReset} onClick={ws.askReset}>Use the standard fields</Button>}
        <Button size="sm" variant="ghost" onClick={ws.refresh} loading={ws.busy}>Refresh</Button>
      </div>
      {!readOnly && <p id="why-ff-save" className="text-console-meta text-muted-2">{ws.conflict ? "Save is unavailable until you choose what to do about the other change above." : !ws.dirty ? "Save is unavailable: nothing has changed." : Object.keys(ws.labelErrors).length ? "Save is unavailable: a label needs fixing." : ws.sending ? "A save is on its way." : ws.unknown ? "Save is unavailable: the last request has no confirmed answer yet." : ""}</p>}
      {ws.note && <p role={ws.note.ok ? "status" : "alert"} className={`text-console-sm ${ws.note.ok ? "text-status-green" : "text-status-red"}`} data-fields-note>{ws.note.text}</p>}

      {preview && <CuePreview fields={draft} rooms={rooms} changed={ws.dirty} />}

      <ConfirmDialog
        open={ws.ask === "reset"}
        title="Use the standard fields?"
        description={`This replaces ${base.kind === "custom" ? `version ${base.version ?? "?"} (${customCount} ${customCount === 1 ? "field" : "fields"} customised)` : "the custom fields"} with the standard fields${ws.dirty ? `, and discards your ${ws.changes.length} unsaved ${ws.changes.length === 1 ? "change" : "changes"}` : ""}.`}
        confirmLabel="Use the standard fields"
        tone="danger"
        onConfirm={() => void ws.confirmReset()}
        onCancel={ws.cancelReset}
      >
        <ul className="list-disc pl-5 text-console-sm text-muted" data-reset-impact>
          <li>Existing cues keep every value they have. Nothing is deleted.</li>
          <li>Labels, groups, department notes and required flags go back to the standard form for everyone on this event.</li>
          <li>The next custom save starts again at version 1, because the standard fields carry no version number. History keeps a one-line summary of each earlier change, not a copy of the old form.</li>
        </ul>
      </ConfirmDialog>
    </div>
  );
}

function ConflictView({ ws }: { ws: FormFieldsApi }) {
  const c = ws.conflict!;
  const latest = c.latest;
  const diff = latest && ws.draft ? changesBetween(latest.fields, ws.draft, (f) => identityOf(f.key)) : [];
  return (
    <section role="alert" aria-label="Fields changed elsewhere" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-form-conflict>
      <p>Someone changed these fields since you opened them. Your edits are kept below and nothing was overwritten.</p>
      {c.failed && <p className="mt-1 text-status-red">{c.failed}</p>}
      {latest ? (
        <>
          <p className="mt-1 text-muted">The current fields {latest.kind === "custom" ? `are version ${latest.version ?? "not numbered"}` : "are the standard fields"}. Compared with your draft: {diff.length === 0 ? "no difference" : diff.map((d) => `${d.heading} (${d.lines.join(" ")})`).join(" · ")}.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={ws.keepMine}>Keep my edits on top of the current fields</Button>
            <Button size="sm" variant="secondary" onClick={ws.useCurrent}>Use the current fields (discard my edits)</Button>
          </div>
          <p className="mt-2 text-console-meta text-muted-2">Keeping your edits applies only the properties you changed to the current fields; nothing is saved until you press Save, and saving then replaces the stored fields with exactly what is shown.</p>
        </>
      ) : (
        <div className="mt-2"><Button size="sm" variant="secondary" loading={c.reading} onClick={() => void ws.reviewLatest()}>Review the current fields</Button></div>
      )}
    </section>
  );
}

/** The cue form as it WOULD be with the draft: the same arranging function and the same field renderer as Add cue and Edit cue. Local to this component: it sends nothing, issues nothing and touches no cue or live state. */
function CuePreview({ fields, rooms, changed }: { fields: FormFieldConfig[]; rooms: AuditoriumsApi; changed: boolean }) {
  const sessions = useSessions();
  const [values, setValues] = useState<Record<string, unknown>>({ type: "item", status: "confirmed", duration: 0, videoSidescreen: "none", timeIsComputed: true });
  const [checked, setChecked] = useState<string[] | null>(null);
  const { essential, details, production } = useMemo(() => arrangeFields(fields, values), [fields, values]);
  const sessionOptions = sessions.map((s) => ({ value: s.id, label: `${s.dayLabel} • ${s.sessionLabel}` }));
  const sectionOptions = [{ value: "", label: "No section" }, ...((sessions.find((s) => s.id === values.sessionId)?.partitions ?? []).map((p) => ({ value: p.id, label: p.label })))];
  const roomOptions = [{ value: "", label: "No auditorium" }, ...((rooms.rooms ?? []).map((a) => ({ value: a.id, label: a.name })))];
  const optionsFor = (f: FormFieldConfig) => (f.key === "sessionId" ? sessionOptions : f.key === "partitionId" ? sectionOptions : f.key === "auditoriumId" ? roomOptions : f.options ?? []);
  const render = (f: FormFieldConfig) => (
    <FieldRenderer key={f.key} field={f} value={values[f.key]} options={optionsFor(f)} error={checked?.includes(f.key) ? [`${displayLabel(f)} is required`] : undefined}
      onChange={(v) => { setChecked(null); setValues((x) => ({ ...x, [f.key]: v })); }} timeIsComputed={Boolean(values.timeIsComputed)} onToggleComputed={(v) => setValues((x) => ({ ...x, timeIsComputed: v }))} />
  );
  const block = (title: string, list: FormFieldConfig[]) => list.length === 0 ? null : (
    <div className="flex flex-col gap-2"><h4 className="text-console-label text-muted">{title}</h4><div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">{list.map(render)}</div></div>
  );
  return (
    <section aria-label="Preview of the cue form" className="rounded-panel border border-line p-3" data-cue-preview>
      <h3 className="text-console-md text-primary">Preview of the cue form</h3>
      <p className="mt-1 text-console-meta text-muted-2">This is the Add cue form as it would look {changed ? "with your unsaved changes" : "now"}, drawn by the same code. It is a preview only: nothing you type here is sent or saved, and no cue is created or changed. The lists show this event&apos;s real shows, sections and auditoriums.</p>
      <div className="mt-3 flex flex-col gap-4">
        {block("Cue essentials", essential)}
        {block("Details", details)}
        {block("Production", production)}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => setChecked(missingRequired(fields, values).map((f) => f.key))}>Try the required fields</Button>
        {checked && <span role="status" className="text-console-sm text-muted" data-preview-check>{checked.length === 0 ? "Every required field is filled; a real cue could be added." : `${checked.length} required ${checked.length === 1 ? "field is" : "fields are"} empty: a real cue could not be added yet.`}</span>}
      </div>
    </section>
  );
}
