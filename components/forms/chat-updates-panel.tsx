"use client";

import { useId } from "react";
import { Button } from "@/components/ui/button";
import { SectionHeader, GroupHeading } from "@/components/ui/section-header";
import { Disclosure } from "@/components/ui/disclosure";
import { LoadingState } from "@/components/ui/loading-state";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { BEFORE_DELIVERY, CHANNELS, STATE_EXAMPLES, technicalText, type ChatBundle, type ChatChannel, type ChatKind } from "@/lib/integrations/chat-preview";
import type { ChatUpdatesApi } from "./use-chat-updates";

// Chat updates (KF-308, Settings 09). A PREVIEW of what a non-critical Slack or Teams message would look like. NO SENDER IS CONNECTED: nothing here is queued, sent, stored or contacts a provider, and there is no Save, Send or enable control.
// Every state shown below the preview is an explanation, not a record. The example text is invented; only the link is real, and it opens this event.
const WRAP = "[overflow-wrap:anywhere]";
type Ready = Extract<ChatBundle, { available: true }>;

function Card({ b, channel }: { b: Ready; channel: ChatChannel }) {
  const slack = channel === "slack";
  return (
    <div className="rounded-panel border border-line-soft bg-card/50 p-3" data-chat-card={channel}>
      <p className="text-console-meta text-muted-2">{slack ? "How this would look in Slack" : "How this would look as a Microsoft Teams card"} (example)</p>
      <p className={cn("mt-2 text-console-md font-semibold text-primary", WRAP)} data-chat-subject>{b.subject}</p>
      <p className={cn("mt-1 text-console-sm text-primary", WRAP)} data-chat-summary>{b.summary}</p>
      <p className="mt-3"><span className="inline-flex rounded-control border border-line px-3 py-1.5 text-console-sm text-muted" data-chat-fake-action>Open in KramFlow</span></p>
    </div>
  );
}

export function ChatUpdatesPanel({ d, eventName }: { d: ChatUpdatesApi; eventName: string | null }) {
  const base = useId();
  const tabId = (c: ChatChannel) => `${base}-tab-${c}`;
  const panelId = `${base}-panel`;
  const announce = <><SectionHeader title="Chat updates" description="Sample text showing what a non-critical update would look like in Slack or Microsoft Teams." /><p role="status" aria-live="polite" className="sr-only" data-chat-announce>{d.announce}</p></>;
  if (d.load === "loading") return <div className="flex flex-col gap-4" data-updates data-load="loading">{announce}<div data-read-loading><LoadingState title="Loading the preview…" className="items-start px-0 py-3 text-left" /></div></div>;
  if (d.load === "failed" || !d.preview) {
    const f = d.failure;
    return (
      <div className="flex flex-col gap-3" data-updates data-load="failed">
        {announce}
        <div role="alert" className="rounded-panel border border-status-red/30 bg-status-red/5 px-4 py-3 text-console-sm text-primary" data-chat-error={f?.kind ?? "unavailable"}>
          <p className="font-semibold">{f?.kind === "denied" ? "No preview. Access withdrawn." : f?.kind === "missing" ? "No preview. Event not found." : "The chat-update preview isn't available."}</p>
          <p className={cn("mt-1 text-muted", WRAP)}>{f?.message ?? "The preview couldn't be read."}</p>
        </div>
        <div><Button size="sm" onClick={d.refresh} aria-busy={d.busy || undefined} data-chat-try-again>Try again</Button></div>
        <p className="max-w-prose text-console-meta text-muted-2">Reading the preview again changes nothing and sends nothing.</p>
      </div>
    );
  }
  const b = d.bundle;
  const select = (k: ChatKind) => d.setKind(k);
  const kindId = (k: ChatKind) => `${base}-kind-${k}`;
  const move = (to: number) => { const c = CHANNELS[(to + CHANNELS.length) % CHANNELS.length]; d.setChannel(c.id); document.getElementById(tabId(c.id))?.focus(); };
  return (
    <div className="flex flex-col gap-4 [&>*]:min-w-0" data-updates data-load="ready" data-stale={d.stale ? "true" : "false"}>
      {announce}
      {d.conflict ? (
        <div className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-chat-unconfirmed>
          <p className="flex flex-wrap items-center gap-2 font-medium"><Badge tone="orange" dot>Unconfirmed</Badge>Delivery status unconfirmed.</p>
          <p className={cn("mt-1 text-muted", WRAP)}>The latest answer contradicts what this page can use. It makes no claim here about delivery or email. The sample below was captured earlier and is only sample text.</p>
        </div>
      ) : (
      <div className="rounded-panel border border-line-soft bg-card px-fit-4 py-3 text-console-sm text-primary" data-sender-off>
        <p className="flex flex-wrap items-center gap-2 font-medium"><Badge>Preview only</Badge>Preview only — no sender connected.</p>
        <p className="mt-1 text-muted">Preview only. Nothing here is queued, sent or stored, and there is nothing to turn on yet.</p>
        <ul className="mt-2 flex flex-col gap-1 text-console-meta text-muted" data-chat-availability>
          <li><span className="font-medium text-primary">Slack and Teams examples:</span> available below, as a local preview.</li>
          <li><span className="font-medium text-primary">Sending to Slack or Teams:</span> not connected. No account, channel or webhook is set up, and none can be added from here.</li>
          <li><span className="font-medium text-primary">Email:</span> not supported. That is a separate matter from chat not being connected.</li>
          <li><span className="font-medium text-primary">Separate from this page:</span> in-app notifications, quiet hours and live control. Chat is never a way to reach someone about anything time-critical.</li>
        </ul>
      </div>
      )}
      {d.stale && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-chat-stale>
          <span className={cn("min-w-0 flex-1", WRAP)}>{d.stale}</span>
          <Button size="sm" onClick={d.refresh} aria-busy={d.busy || undefined}>Try again</Button>
        </div>
      )}
      <p className={cn("text-console-meta text-muted-2", WRAP)} data-chat-context>
        {eventName ? <>This event: <span className="font-medium text-primary">{eventName}</span>. </> : null}
        The example text below is invented; it isn&apos;t taken from this event. <span data-chat-captured>Preview captured {new Date(d.preview.capturedAtMs).toLocaleTimeString()}.</span>
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex w-full min-w-0 flex-col gap-1 sm:w-auto sm:max-w-full">
          <span className="text-console-meta text-muted-2" id={`${base}-kind`}>Example</span>
          <div role="radiogroup" aria-labelledby={`${base}-kind`} className="flex flex-wrap gap-1" data-chat-kinds>
            {d.preview.bundles.map((x, i, all) => (
              <button key={x.kind} id={kindId(x.kind)} type="button" role="radio" aria-checked={d.kind === x.kind} tabIndex={d.kind === x.kind ? 0 : -1} onClick={() => select(x.kind)}
                onKeyDown={(e) => { const go = (to: number) => { const n = all[(to + all.length) % all.length]; select(n.kind); document.getElementById(kindId(n.kind))?.focus(); }; if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); go(i + 1); } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); go(i - 1); } }}
                className={cn("min-h-9 rounded-control border px-3 py-1.5 text-left text-console-sm cursor-pointer transition-colors [@media(pointer:coarse)]:min-h-11", "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent", d.kind === x.kind ? "border-accent bg-raised font-medium text-primary" : "border-line-soft text-muted hover:text-primary")}>
                {x.available ? x.label : `${x.label} (unavailable)`}
              </button>
            ))}
          </div>
        </div>
        <div role="tablist" aria-label="Channel" className="grid w-full max-w-full grid-cols-2 gap-1 rounded-control border border-line-soft p-1 sm:w-auto" data-chat-tabs>
          {CHANNELS.map((c, i) => (
            <button key={c.id} id={tabId(c.id)} type="button" role="tab" aria-selected={d.channel === c.id} aria-controls={panelId} tabIndex={d.channel === c.id ? 0 : -1}
              onClick={() => d.setChannel(c.id)}
              onKeyDown={(e) => { if (e.key === "ArrowRight") { e.preventDefault(); move(i + 1); } else if (e.key === "ArrowLeft") { e.preventDefault(); move(i - 1); } else if (e.key === "Home") { e.preventDefault(); move(0); } else if (e.key === "End") { e.preventDefault(); move(CHANNELS.length - 1); } }}
              className={cn("min-h-9 rounded-[5px] px-3 py-1.5 text-console-sm cursor-pointer transition-colors [@media(pointer:coarse)]:min-h-11", "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent", d.channel === c.id ? "bg-raised font-medium text-primary" : "text-muted hover:text-primary")}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
      <div id={panelId} role="tabpanel" aria-labelledby={tabId(d.channel)} className="flex flex-col gap-3" data-chat-panel>
        {b && b.available ? (
          <>
            <Card b={b} channel={d.channel} />
            <div className="flex flex-col gap-1">
              <a href={b.link} className={cn("inline-flex min-h-8 items-center text-console-sm text-primary underline [@media(pointer:coarse)]:min-h-11", WRAP)} data-chat-link>{b.linkLabel}</a>
              <p className="text-console-meta text-muted-2">This link opens the real event, not a practice copy. Only the link is real; the example text is invented.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => void d.copyText("text")} data-chat-copy-text>Copy sample text</Button>
              <Button size="sm" variant="ghost" onClick={() => void d.copyText("tech")} data-chat-copy-tech>Copy technical payload</Button>
              <Button size="sm" variant="ghost" onClick={d.refresh} aria-busy={d.busy || undefined} data-chat-refresh>Refresh preview</Button>
            </div>
            <p className="text-console-meta text-muted-2">Copying puts the text on your clipboard. It does not send, queue or save anything.</p>
            {d.copy?.status === "failed" && d.copy.fallback !== null && (
              <label className="flex flex-col gap-1 text-console-meta text-muted-2" data-chat-copy-fallback>
                Your browser didn&apos;t allow copying. Select this text and copy it yourself:
                <textarea readOnly rows={5} value={d.copy.fallback} onFocus={(e) => e.currentTarget.select()} className={cn("w-full rounded-control border border-line-field bg-raised p-2 text-console-sm text-primary", WRAP)} />
              </label>
            )}
            <Disclosure data-chat-tech title="Technical details" description="The exact payload the formatter produced, for support." bodyClassName="text-console-meta text-muted-2">
              <p>This is exactly what the formatter produced for {d.channel === "slack" ? "Slack" : "Microsoft Teams"}, from the same text shown above. Contact-shaped values, web addresses and channel-wide mentions are hidden by pattern; a name, an address written another way or a description of a person is not recognised, so don&apos;t type personal details into any message.</p>
              <p className={cn("mt-2", WRAP)} data-chat-key>Proposed local identity key (an idea for a future queue, not a delivery guarantee): {b.dedupeKey}</p>
              <pre tabIndex={0} aria-label="Technical payload" className={cn("mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-control border border-line-soft p-2", WRAP)}>{technicalText(b, d.channel)}</pre>
            </Disclosure>
          </>
        ) : b ? (
          <p className="rounded-panel border border-line-soft px-4 py-3 text-console-sm text-muted" data-chat-unavailable>{b.reason}</p>
        ) : null}
      </div>
      <section aria-label="Delivery states" className="flex flex-col gap-1" data-chat-states>
        <GroupHeading>How delivery states would work (examples only)</GroupHeading>
        {d.conflict ? <p className="text-console-sm text-muted">These are explanations only; none is a record of a real message.</p> : <p className="text-console-sm text-muted">None of these exists yet. There is no sender, no retry worker and no message history, so nothing here is a record of a real message.</p>}
        <ul>{STATE_EXAMPLES.map((x) => <li key={x.id} className={cn("text-console-sm", WRAP)}><span className="font-medium text-primary">{x.label}.</span> <span className="text-muted">{x.text}</span></li>)}</ul>
      </section>
      <Disclosure data-chat-before title="What is needed before delivery can be enabled" description="Decisions and work for the owner, in a separate task. Nothing is asked for here.">
        <p className="text-console-meta text-muted-2">Nothing below is asked for or stored here. These are decisions and work for the owner, in a separate task.</p>
        <ul className="mt-2 flex list-disc flex-col gap-1 pl-[min(1.25rem,6.25vw)]">{BEFORE_DELIVERY.map((x) => <li key={x.id} className={cn("text-console-sm text-muted", WRAP)}><span className="font-medium text-primary">{x.label}.</span> {x.text}{x.proposed ? <> <em className="not-italic text-muted-2">({x.proposed})</em></> : null}</li>)}</ul>
      </Disclosure>
    </div>
  );
}
