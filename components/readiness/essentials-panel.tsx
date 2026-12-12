"use client";

import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { FormModal, useFormDraft, uncertainCode } from "@/components/readiness/use-form-draft";
import { Textarea } from "@/components/ui/textarea";
import { ageLabel, fallbackPacket } from "@/lib/domain/requirements";
import { ESSENTIAL_KEYS } from "@/lib/domain/requirements-input";
import { readCache, type CachedEssentials, type EssentialRow } from "@/lib/use-readiness";
import { useNotify, type Env } from "@/components/readiness/env";
import { NativeSelect } from "@/components/readiness/parts";

// Essentials (KF-194) and the fallback packet (KF-229): the things people ask about all day, kept in one scoped place, and the files that
// must still be reachable when the venue network is not. Every held copy shows its version and age; none is passed off as current.
export const ESSENTIAL_LABEL: Record<(typeof ESSENTIAL_KEYS)[number], string> = {
  access: "Access and entry", parking: "Parking", venue_map: "Venue map", contacts: "Approved contacts", call_sheet: "Call sheet", emergency: "Emergency instructions", support_owner: "Support and fallback owner",
};

export function EssentialsList({ essentials, assetName }: { essentials: EssentialRow[]; assetName: (id: string) => { name: string; version: number; url: string | null } | null }) {
  return (
    <ul className="flex flex-col gap-3">
      {ESSENTIAL_KEYS.map((k) => {
        const e = essentials.find((x) => x.key === k);
        const asset = e?.assetId ? assetName(e.assetId) : null;
        return (
          <li key={k} className="min-w-0 rounded-panel border border-line-soft px-4 py-3 flex flex-col gap-1 [overflow-wrap:anywhere]" data-essential={k}>
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="text-console-sm font-medium text-primary">{ESSENTIAL_LABEL[k]}</h4>
              {e && <Badge tone="muted">{e.audience === "all" ? "everyone" : "crew only"}</Badge>}
            </div>
            {e && e.body ? <p className="text-console-sm text-muted whitespace-pre-wrap">{e.body}</p> : <p className="text-console-meta text-muted-2">{e ? "No text." : "Not written yet."}</p>}
            {asset && <p className="text-console-meta text-muted-2">{asset.url ? <a className="underline underline-offset-2 hover:text-primary" href={asset.url} target="_blank" rel="noopener noreferrer">{asset.name}</a> : asset.name} (version {asset.version})</p>}
            {e && <p className="text-console-meta text-muted-2">Updated {e.updatedAt.slice(0, 16).replace("T", " ")} UTC{e.updatedByName ? ` by ${e.updatedByName}` : ""}</p>}
          </li>
        );
      })}
    </ul>
  );
}

export function EssentialsPanel({ env }: { env: Env }) {
  const notify = useNotify();
  const editForm = useFormDraft<{ key: (typeof ESSENTIAL_KEYS)[number]; body: string; audience: "crew" | "all"; assetId: string; version: number | null }>();
  const edit = editForm.draft;
  // The offline copy is rewritten by every successful read, so it is looked up again whenever the snapshot changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- env.snap is the trigger, not an input
  const cache: CachedEssentials | null = useMemo(() => readCache(env.eventId), [env.eventId, env.snap]);
  const assets = env.snap.media.filter((m) => !m.removedAt);
  const packet = fallbackPacket(assets, env.nowMs);
  const asset = (id: string) => {
    const m = assets.find((x) => x.id === id);
    return m ? { name: m.name, version: m.version, url: m.locationUrl } : null;
  };
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Essentials" className="flex flex-col gap-3">
        <h3 className="text-console-md text-primary">Essentials</h3>
        <EssentialsList essentials={env.snap.essentials} assetName={asset} />
        {env.snap.can.manage && (
          <div className="flex gap-2 flex-wrap">
            {ESSENTIAL_KEYS.map((k) => {
              const e = env.snap.essentials.find((x) => x.key === k);
              return <Button key={k} size="sm" variant="ghost" onClick={() => editForm.start({ key: k, body: e?.body ?? "", audience: e?.audience ?? "crew", assetId: e?.assetId ?? "", version: e ? e.version : null })}>{e ? "Edit" : "Write"} {ESSENTIAL_LABEL[k].toLowerCase()}</Button>;
            })}
          </div>
        )}
      </section>

      <section aria-label="Fallback packet" className="flex flex-col gap-3">
        <h3 className="text-console-md text-primary">Fallback packet</h3>
        <p className="text-console-meta text-muted-2 max-w-[65ch]">Files marked essential, with the version held for use if the network fails. A held copy that is behind the current version, or missing, is shown as such.</p>
        {packet.length === 0 ? <p className="text-console-sm text-muted-2">No file is marked essential.</p> : (
          <ul className="flex flex-col gap-2">
            {packet.map((p) => (
              <li key={p.assetId} className="rounded-panel border border-line-soft px-4 py-2.5 flex items-center gap-2 flex-wrap" data-fallback={p.state}>
                <span className="text-console-sm text-primary">{p.name}</span>
                <Badge tone={p.state === "current" ? "green" : p.state === "behind" ? "orange" : "red"}>{p.state === "current" ? "held copy is current" : p.state === "behind" ? "held copy is behind" : "no copy held"}</Badge>
                <span className="text-console-meta text-muted-2">current version {p.version}{p.cachedVersion !== null ? ` · held version ${p.cachedVersion}, ${ageLabel(p.cachedAgeMinutes ?? 0)} ago` : ""}</span>
                {p.url && <a className="text-console-meta underline underline-offset-2 text-muted hover:text-primary" href={p.url} target="_blank" rel="noopener noreferrer">Open</a>}
              </li>
            ))}
          </ul>
        )}
        <p className="text-console-meta text-muted-2" data-offline-copy>
          {cache ? `This device keeps an offline copy of the essentials, saved ${ageLabel((env.nowMs - cache.savedAt) / 60_000)} ago${cache.planVersion !== null ? `, from plan version ${cache.planVersion}` : ""}. If the network drops it is shown with that age.` : "This device has no offline copy of the essentials yet."}
        </p>
      </section>

      {edit && (
        <FormModal form={editForm} title={ESSENTIAL_LABEL[edit.key]} size="md">
          {(requestClose) => (
          <form className="flex flex-col gap-4" onSubmit={(e) => {
            e.preventDefault();
            void editForm.submit(async (d) => {
              const r = await env.run({ op: "essential.save", key: d.key, expectedVersion: d.version, body: d.body, audience: d.audience, assetId: d.assetId || null });
              if (r.ok) { notify(r, "Saved."); return { ok: true }; }
              return { ok: false, error: r.error, unknown: uncertainCode(r) };
            });
          }}>
            <FormField label="Text"><Textarea rows={6} maxLength={4000} value={edit.body} onChange={(e) => editForm.set({ ...edit, body: e.target.value })} /></FormField>
            <FormField label="Who sees it">
              <NativeSelect value={edit.audience} onChange={(v) => editForm.set({ ...edit, audience: v as "crew" | "all" })} aria-label="Who sees it">
                <option value="crew">The crew and the people running the show</option>
                <option value="all">Everyone on the event</option>
              </NativeSelect>
            </FormField>
            <FormField label="Linked file (optional)">
              <NativeSelect value={edit.assetId} onChange={(v) => editForm.set({ ...edit, assetId: v })} aria-label="Linked file">
                <option value="">None</option>
                {assets.map((m) => (<option key={m.id} value={m.id}>{m.name} (version {m.version})</option>))}
              </NativeSelect>
            </FormField>
            {editForm.error && <p role="alert" className="text-console-meta text-status-red">{editForm.error}</p>}
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={requestClose}>Cancel</Button><Button type="submit" variant="primary" disabled={env.busy}>Save</Button></div>
          </form>
          )}
        </FormModal>
      )}
    </div>
  );
}
