"use client";

import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { effectiveAccess } from "@/lib/domain/effective-access";
import { scopeName, grantPresetLabel, type AccessPerson, type GrantLite } from "@/lib/domain/collaborators";
import type { CollaboratorsApi } from "@/components/forms/use-collaborators";
import type { Grant, ScopeKind } from "@/lib/domain/capabilities";

// What each person can do, and why (KF-293), as a SECONDARY disclosure under Collaborators. A read-only explanation over the same grants the server enforces: it grants nothing. It is read together with the roster
// (same revision, one Refresh) and validated strictly. An answer that couldn't be read, or a person whose scoped grants couldn't be read, is never shown as "no access" or "no additional rights".
const toGrants = (gs: GrantLite[], label: (g: GrantLite) => string): (Grant & { label?: string })[] => gs.map((g) => ({ role: g.role, scope: g.scope, ...(g.only ? { only: g.only } : {}), label: label(g) }));

export function AccessExplanation({ c }: { c: CollaboratorsApi }) {
  const a = c.access;
  const targets = c.scopes.value?.targets ?? null;
  const label = (g: GrantLite) => scopeName(g.scope.kind as ScopeKind, g.scope.id, "", targets);
  return (
    <Disclosure className="mt-8" data-effective-access data-load={a.load} title="Who can do what, and why" heading="h3" description="An explanation of each person's access. It changes nothing." bodyClassName="flex flex-col gap-3">
      <div className="flex flex-col gap-3">
        <p className="text-console-meta text-muted-2 max-w-prose">This explains access; it does not change it. To change someone&rsquo;s access, use Change role or Scoped access above. A base role and scoped grants add together: nothing a grant gives is taken away by the base role.</p>
        {a.load === "loading" && <p role="status" className="text-console-sm text-muted">Loading…</p>}
        {a.load === "failed" && (
          <p role="alert" className="text-console-sm text-status-red" data-access-failed>{a.failure?.message ?? "Couldn’t read access."} That is not the same as no access. <Button size="sm" variant="ghost" onClick={c.refresh} disabled={a.busy}><RefreshCw className="h-3 w-3" strokeWidth={2} />Try again</Button></p>
        )}
        {a.stale && <p role="status" className="text-console-meta text-status-orange" data-access-stale>This may be out of date: the latest read failed. <Button size="sm" variant="ghost" onClick={c.refresh} disabled={a.busy}>Try again</Button></p>}
        {a.value && (
          <>
            <Person who="You" status="signed in" grants={toGrants(a.value.mine, label)} readable={a.value.mineReadable} open />
            {a.value.rosterNote && <p role="alert" className="text-console-sm text-status-red">{a.value.rosterNote}</p>}
            {a.value.roster?.map((p, i) => <PersonRow key={`${p.who}-${i}`} p={p} label={label} />)}
            {a.value.roster === null && !a.value.rosterNote && <p className="text-console-meta text-muted-2">Only the people who manage members can see everyone&rsquo;s access.</p>}
            <Button size="sm" variant="ghost" className="w-fit" onClick={c.refresh} disabled={a.busy} aria-label="Refresh the access explanation and the list of people"><RefreshCw className="h-3 w-3" strokeWidth={2} />Refresh</Button>
          </>
        )}
      </div>
    </Disclosure>
  );
}

function PersonRow({ p, label }: { p: AccessPerson; label: (g: GrantLite) => string }) {
  return <Person who={p.who} status={p.status} grants={toGrants(p.grants, label)} readable={p.grantsReadable} />;
}

function Person({ who, status, grants, readable, open = false }: { who: string; status: string; grants: (Grant & { label?: string })[]; readable: boolean; open?: boolean }) {
  const e = effectiveAccess(grants);
  const pending = status === "pending";
  const allowed = e.lines.filter((l) => l.allowed);
  const denied = e.lines.filter((l) => !l.allowed);
  return (
    <details className="rounded-panel border border-line-soft px-fit-3 py-2" open={open} data-person={who}>
      <summary className="cursor-pointer -mx-[max(4px,calc(24px-0.75rem))] -my-2 rounded-panel px-fit-3 sm:-mx-3 py-2 text-console-sm text-primary [overflow-wrap:anywhere] hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:py-2.5">{who} <span className="text-muted-2">({status}) · {pending ? "no access until they accept" : `${allowed.length} abilities`}</span></summary>
      {pending && <p className="mt-1 text-console-meta text-muted-2">They have been invited but have not accepted, so they can do nothing yet. What follows is what they would be able to do.</p>}
      <p className="mt-2 text-console-meta text-muted-2">Grants:</p>
      <ul className="flex flex-col gap-0.5">{grants.map((g, i) => <li key={i} className="text-console-sm [overflow-wrap:anywhere]">{g.scope.kind === "event" ? `${grantPresetLabel(g.role)} for ${g.label}` : `${grantPresetLabel(g.role)} at ${g.label}`}{g.only ? ` (limited)` : ""}</li>)}</ul>
      {!readable && <p role="alert" className="mt-2 text-console-sm text-status-orange">Their scoped grants couldn&rsquo;t be read, so they may be able to do more than listed. That is not the same as no additional rights.</p>}
      <ul className="mt-2 grid gap-1 sm:grid-cols-2">
        {allowed.map((l) => <li key={l.capability} className="text-console-sm text-primary [overflow-wrap:anywhere]">✓ {l.words}<span className="block text-console-meta text-muted-2">{l.via}</span></li>)}
        {denied.map((l) => <li key={l.capability} className="text-console-sm text-muted-2 [overflow-wrap:anywhere]">✗ {l.words}</li>)}
      </ul>
    </details>
  );
}
