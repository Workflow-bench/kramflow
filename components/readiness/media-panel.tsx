"use client";

import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { FormModal, useFormDraft, uncertainCode } from "@/components/readiness/use-form-draft";
import { Checkbox } from "@/components/ui/checkbox";
import { mediaStatus, type MediaAsset } from "@/lib/domain/requirements";
import { MEDIA_KINDS } from "@/lib/domain/requirements-input";
import { newId } from "@/lib/use-readiness";
import { useNotify, type Env } from "@/components/readiness/env";
import { NativeSelect, StateChip, whenLabel } from "@/components/readiness/parts";

// Media references (KF-227, KF-228): a file existing, being approved for THIS version, being reachable and being tested are four separate facts.
// KramFlow keeps the reference (name, version, approval, link), not the file itself.
interface Draft { id: string; expectedVersion: number | null; name: string; kind: string; locationUrl: string; essential: boolean }

export function MediaPanel({ env }: { env: Env }) {
  const notify = useNotify();
  const addForm = useFormDraft<Draft>();
  const replaceForm = useFormDraft<{ asset: MediaAsset; url: string }>();
  const draft = addForm.draft;
  const replace = replaceForm.draft;
  const assets = env.snap.media.filter((m) => !m.removedAt);
  const reqsFor = (id: string) => env.view.active.filter((r) => r.kind === "media" && r.mediaAssetId === id);
  const unlinked = env.view.active.filter((r) => r.kind === "media" && !r.mediaAssetId);

  async function act(cmd: Record<string, unknown>, ok: string) {
    const r = await env.run(cmd);
    notify(r, ok);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-console-meta text-muted-2 max-w-[60ch]">KramFlow keeps a reference to each file with its version and approval. The file itself stays where you keep it; open it from the link.</p>
        {env.snap.can.manage && <Button variant="primary" onClick={() => addForm.start({ id: newId(), expectedVersion: null, name: "", kind: "video", locationUrl: "", essential: false })}><Plus className="h-4 w-4" strokeWidth={2} /> Add a file reference</Button>}
      </div>

      {unlinked.length > 0 && (
        <section aria-label="Cues waiting for a file" className="rounded-panel border border-status-red/40 bg-status-red/5 px-4 py-3 flex flex-col gap-1">
          <h3 className="text-console-sm font-medium text-primary">Missing: {unlinked.length} media requirement{unlinked.length === 1 ? " has" : "s have"} no file</h3>
          <ul className="text-console-meta text-muted">
            {unlinked.map((r) => {
              const cue = r.scope.id ? env.view.cues[r.scope.id] : undefined;
              return <li key={r.id}>{r.title}{cue ? ` · ${cue.title}` : ""} · owner {r.ownerName ?? "nobody named"}</li>;
            })}
          </ul>
        </section>
      )}

      {assets.length === 0 ? (
        <EmptyState title="No files recorded" body="Add a reference to each file a cue plays or shows, then link it to the cue from Requirements." />
      ) : (
        <ul className="flex flex-col gap-3">
          {assets.map((m) => {
            const st = mediaStatus(m);
            const used = reqsFor(m.id);
            return (
              <li key={m.id} className="rounded-panel border border-line-soft bg-card/50 px-4 py-3 flex flex-col gap-1.5" data-asset={m.id}>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-console-sm font-medium text-primary">{m.name}</span>
                  <Badge tone="muted">version {m.version}</Badge>
                  <Badge tone={st.approved ? "green" : st.issues.includes("rejected") || st.issues.includes("replaced") ? "red" : "orange"}>{st.approved ? "approved for this version" : st.issues.includes("replaced") ? "replaced since approval" : st.issues.includes("rejected") ? "rejected" : "not approved"}</Badge>
                  <Badge tone={m.accessible === true ? "green" : m.accessible === false ? "red" : "muted"}>{m.accessible === true ? "opens" : m.accessible === false ? "does not open" : "not checked"}</Badge>
                  {m.essential && <Badge tone="blue">essential</Badge>}
                </div>
                <p className="text-console-meta text-muted">{st.summary}</p>
                <p className="text-console-meta text-muted-2">
                  {m.approvedByName && m.approvedAt ? `Approval by ${m.approvedByName}, ${whenLabel(m.approvedAt, env.clock)}. ` : "Nobody has reviewed it. "}
                  {m.accessibleCheckedAt ? `Checked ${whenLabel(m.accessibleCheckedAt, env.clock)}. ` : ""}
                  {m.locationUrl ? <a className="underline underline-offset-2 hover:text-primary" href={m.locationUrl} target="_blank" rel="noopener noreferrer">Open the file</a> : "No link recorded."}
                </p>
                {used.length > 0 && (
                  <ul className="text-console-meta text-muted-2 flex flex-col gap-0.5">
                    {used.map((r) => {
                      const e = env.view.evals.get(r.id)!;
                      const cue = r.scope.id ? env.view.cues[r.scope.id] : undefined;
                      return <li key={r.id} className="flex items-center gap-2 flex-wrap"><StateChip state={e.state} /> {cue ? `${cue.title} (${cue.showLabel})` : r.title} · resolution owner {r.ownerName ?? "nobody named"}{e.state !== "ready" ? ` · ${e.reasons[0]}` : ""}</li>;
                    })}
                  </ul>
                )}
                <div className="flex gap-2 flex-wrap mt-1">
                  {env.snap.can.assert && <Button size="sm" variant="secondary" onClick={() => void act({ op: "media.access", id: m.id, expectedVersion: m.version, accessible: true }, `Recorded: version ${m.version} opens.`)}>It opens</Button>}
                  {env.snap.can.assert && <Button size="sm" variant="ghost" onClick={() => void act({ op: "media.access", id: m.id, expectedVersion: m.version, accessible: false }, `Recorded: version ${m.version} does not open.`)}>It doesn&apos;t open</Button>}
                  {env.snap.can.review && !st.approved && <Button size="sm" variant="secondary" onClick={() => void act({ op: "media.review", id: m.id, expectedVersion: m.version, approval: "approved" }, `Approved version ${m.version}.`)}>Approve version {m.version}</Button>}
                  {env.snap.can.review && <Button size="sm" variant="ghost" onClick={() => void act({ op: "media.review", id: m.id, expectedVersion: m.version, approval: "rejected" }, "Rejected.")}>Reject</Button>}
                  {env.snap.can.manage && <Button size="sm" variant="ghost" onClick={() => replaceForm.start({ asset: m, url: m.locationUrl ?? "" })}>Replace the file…</Button>}
                  {env.snap.can.manage && <Button size="sm" variant="ghost" onClick={() => void act({ op: "media.cache", id: m.id, expectedVersion: m.version }, `Recorded: a copy of version ${m.version} is held for fallback.`)}>A copy is held for fallback</Button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {draft && (
        <FormModal form={addForm} title="Add a file reference" size="md">
          {(requestClose) => (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void addForm.submit(async (d) => { const r = await env.run({ op: "media.save", id: d.id, expectedVersion: d.expectedVersion, name: d.name, kind: d.kind, locationUrl: d.locationUrl || null, essential: d.essential }); if (r.ok) { notify(r, "Saved."); return { ok: true }; } return { ok: false, error: r.error, unknown: uncertainCode(r) }; }); }}>
            <FormField label="Name"><Input value={draft.name} maxLength={160} onChange={(e) => addForm.set({ ...draft, name: e.target.value })} /></FormField>
            <FormField label="Kind"><NativeSelect value={draft.kind} onChange={(v) => addForm.set({ ...draft, kind: v })} aria-label="Kind">{MEDIA_KINDS.map((k) => (<option key={k} value={k}>{k}</option>))}</NativeSelect></FormField>
            <FormField label="Link to the file (web address)"><Input type="url" value={draft.locationUrl} maxLength={500} onChange={(e) => addForm.set({ ...draft, locationUrl: e.target.value })} /></FormField>
            <Checkbox checked={draft.essential} onChange={(v) => addForm.set({ ...draft, essential: v })} label="Essential: keep it in the fallback packet" />
            {addForm.error && <p role="alert" className="text-console-meta text-status-red">{addForm.error}</p>}
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={requestClose}>Cancel</Button><Button type="submit" variant="primary" disabled={env.busy || !draft.name.trim()}>Save</Button></div>
          </form>
          )}
        </FormModal>
      )}
      {replace && (
        <FormModal form={replaceForm} title={`Replace ${replace.asset.name}`} size="md">
          {(requestClose) => (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void replaceForm.submit(async (d) => { const r = await env.run({ op: "media.replace", id: d.asset.id, expectedVersion: d.asset.version, locationUrl: d.url || null }); if (r.ok) { notify(r, `Now version ${d.asset.version + 1}. It needs approving again.`); return { ok: true }; } return { ok: false, error: r.error, unknown: uncertainCode(r) }; }); }}>
            <p className="text-console-meta text-muted-2">The file becomes version {replace.asset.version + 1}. Earlier approvals and tests were for version {replace.asset.version}, so cues using it will show as out of date until it is approved and tested again.</p>
            <FormField label="Link to the new file"><Input type="url" value={replace.url} maxLength={500} onChange={(e) => replaceForm.set({ ...replace, url: e.target.value })} /></FormField>
            {replaceForm.error && <p role="alert" className="text-console-meta text-status-red">{replaceForm.error}</p>}
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={requestClose}>Cancel</Button><Button type="submit" variant="primary" disabled={env.busy}>Replace</Button></div>
          </form>
          )}
        </FormModal>
      )}
    </div>
  );
}
