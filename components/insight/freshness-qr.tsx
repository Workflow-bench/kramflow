"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";

type State = { s: "loading" } | { s: "disabled" } | { s: "no_issue" } | { s: "unavailable" } | { s: "ready"; issue: number; url: string; img: string; at: string };

// The freshness code on a printed page (KF-367). The version in it is the real latest issued version, read when the page was opened; the code and its token are made by the server.
// Every state says what is true: not configured (no code is printed), nothing issued yet, could not be read, or ready. A scan needs a connection: offline, the paper cannot be checked.
export function FreshnessQr({ eventId, pack, issue }: { eventId: string; pack: "cue-sheet" | "call-sheet" | "emergency"; /** The issued version this page was made from, when it was made from one. Otherwise the latest issued version is named. */ issue?: number | null }) {
  const [st, setSt] = useState<State>({ s: "loading" });
  useEffect(() => {
    let live = true;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 12_000);
    fetch(`/api/events/${encodeURIComponent(eventId)}/freshness-qr?pack=${pack}${issue ? `&issue=${issue}` : ""}`, { cache: "no-store", signal: ctl.signal })
      .then((r) => r.json())
      .then(async (d) => {
        if (!live) return;
        if (!d?.ok) return setSt({ s: "unavailable" });
        if (d.state === "ready") {
          const img = await QRCode.toDataURL(d.url, { margin: 1, width: 160, errorCorrectionLevel: "M" });
          if (live) setSt({ s: "ready", issue: d.issue, url: d.url, img, at: d.generatedAt });
        } else setSt({ s: d.state === "disabled" ? "disabled" : d.state === "no_issue" ? "no_issue" : "unavailable" });
      })
      .catch(() => live && setSt({ s: "unavailable" }))
      .finally(() => clearTimeout(t));
    return () => { live = false; ctl.abort(); clearTimeout(t); };
  }, [eventId, pack, issue]);
  return (
    <aside aria-label="Is this paper the latest?" data-freshness={st.s} className="mt-4 flex items-start gap-3 rounded border border-neutral-300 p-3 text-xs text-neutral-700 print:break-inside-avoid">
      {st.s === "ready" && (
        // eslint-disable-next-line @next/next/no-img-element -- a generated data URL, printed as-is
        <img src={st.img} width={96} height={96} alt={`Scan to check whether this paper is the latest. It was printed when version ${st.issue} was the latest issued.`} />
      )}
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="font-medium text-neutral-900">Is this paper the latest?</p>
        {st.s === "loading" && <p role="status">Checking whether a code can be printed…</p>}
        {st.s === "ready" && <p>Scan the code. {issue ? `This paper was made from issued version ${st.issue}.` : `When this was printed, version ${st.issue} was the latest issued. This paper shows the current plan, which can include changes not issued yet.`} Scanning needs a connection; offline, ask the production office.</p>}
        {st.s === "disabled" && <p>The freshness check isn&apos;t set up on this deployment, so this paper carries no code. Ask the production office which version is current.</p>}
        {st.s === "no_issue" && <p>No version has been issued yet, so there is nothing to check this paper against.</p>}
        {st.s === "unavailable" && <p role="alert">Couldn&apos;t make a code just now. Ask the production office which version is current.</p>}
      </div>
    </aside>
  );
}
