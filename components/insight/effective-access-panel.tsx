"use client";

import { useEffect, useState } from "react";
import { effectiveAccess } from "@/lib/domain/effective-access";
import type { Grant } from "@/lib/domain/capabilities";

type GrantLite = { role: Grant["role"]; scope: Grant["scope"]; only: Grant["only"] | null; label: string };
type Roster = { who: string; status: string; grants: GrantLite[] }[];
type State = { s: "loading" } | { s: "error" } | { s: "ready"; mine: GrantLite[]; roster: Roster | null; note: string | null };
const toGrants = (gs: GrantLite[]): (Grant & { label?: string })[] => gs.map((g) => ({ role: g.role, scope: g.scope, ...(g.only ? { only: g.only } : {}), label: g.label }));

// What each person can do, and why (KF-293). A read-only explanation over the same grants the server enforces. It adds no way to grant anything: changing someone's access stays in
// Collaborators.
export function EffectiveAccessPanel({ eventId }: { eventId: string }) {
  const [st, setSt] = useState<State>({ s: "loading" });
  useEffect(() => {
    let live = true;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 12_000);
    fetch(`/api/events/${encodeURIComponent(eventId)}/access`, { cache: "no-store", signal: ctl.signal })
      .then((r) => r.json())
      .then((d) => live && setSt(d?.ok ? { s: "ready", mine: d.mine, roster: d.roster, note: d.rosterNote } : { s: "error" }))
      .catch(() => live && setSt({ s: "error" }))
      .finally(() => clearTimeout(t));
    return () => { live = false; ctl.abort(); clearTimeout(t); };
  }, [eventId]);
  return (
    <section aria-label="Who can do what" className="mt-8 flex flex-col gap-3" data-effective-access>
      <h3 className="text-console-label uppercase tracking-wide text-muted-2">Who can do what</h3>
      <p className="text-console-meta text-muted-2">This explains access; it does not change it. To change someone&apos;s access, use the list above.</p>
      {st.s === "loading" && <p role="status" className="text-console-sm text-muted">Loading…</p>}
      {st.s === "error" && <p role="alert" className="text-console-sm text-status-red">Couldn&apos;t read access. That is not the same as no access.</p>}
      {st.s === "ready" && <Person who="You" status="signed in" grants={st.mine} open />}
      {st.s === "ready" && st.note && <p role="alert" className="text-console-sm text-status-red">{st.note}</p>}
      {st.s === "ready" && st.roster && st.roster.map((p, i) => <Person key={`${p.who}-${i}`} who={p.who} status={p.status} grants={p.grants} />)}
      {st.s === "ready" && st.roster === null && !st.note && <p className="text-console-meta text-muted-2">Only people who manage members can see everyone&apos;s access.</p>}
    </section>
  );
}

function Person({ who, status, grants, open = false }: { who: string; status: string; grants: GrantLite[]; open?: boolean }) {
  const e = effectiveAccess(toGrants(grants));
  const pending = status === "pending";
  const allowed = e.lines.filter((l) => l.allowed);
  const denied = e.lines.filter((l) => !l.allowed);
  return (
    <details className="rounded-panel border border-line-soft px-fit-3 py-2" open={open} data-person={who}>
      <summary className="cursor-pointer text-console-sm text-primary [overflow-wrap:anywhere]">{who} <span className="text-muted-2">({status}) · {pending ? "no access until they accept" : e.sentence}</span></summary>
      {pending && <p className="mt-1 text-console-meta text-muted-2">They have been invited but have not accepted, so they can do nothing yet. What follows is what they would be able to do.</p>}
      <ul className="mt-2 grid gap-1 sm:grid-cols-2">
        {allowed.map((l) => <li key={l.capability} className="text-console-sm text-primary [overflow-wrap:anywhere]">✓ {l.words}<span className="block text-console-meta text-muted-2">{l.via}</span></li>)}
        {denied.map((l) => <li key={l.capability} className="text-console-sm text-muted-2 [overflow-wrap:anywhere]">✗ {l.words}</li>)}
      </ul>
    </details>
  );
}
