// Server side of the Chat updates preview (Settings 09). Builds the answer from INVENTED example content only. It reads nothing about the event (no name, cues, crew, contacts, requirements, history or live state), writes nothing,
// queues nothing and contacts no provider. The record link is built here from the event id and a registered destination; the browser never supplies a link or a path.
import { destinationById } from "@/lib/nav/destinations";
import { dedupeKey, slackFrom, teamsFrom, cleanMessage, type UpdateMessage } from "@/lib/integrations/notifier";
import { CHAT_KINDS, CHAT_SCHEMA, CHAT_VERSION, eventPathFor, linkLabelFor, type ChatKind } from "@/lib/integrations/chat-preview";

// Synthetic on purpose: each text says it is an example. The plan example carries a made-up contact so the masking is visible; 555 numbers and example.com are reserved for fiction.
const SAMPLES: Record<ChatKind, { subject: string; summary: string; version: number }> = {
  "plan-issued": { subject: "Example: plan issued", summary: "Version 3 of the example plan is issued. Two example calls moved. Questions: call +1 555 010 0199 or sm@example.com.", version: 3 },
  "call-changed": { subject: "Example: Q&A call changed", summary: "The example call \"Opening remarks\" now starts 10 minutes later. Open the plan to see the whole day.", version: 1 },
  "requirement-flagged": { subject: "Example: requirement flagged", summary: "An example requirement needs confirming: two handheld microphones for the example panel. Open readiness to see who confirmed what.", version: 1 },
};

export function buildChatPreview(eventId: string, appUrl: string, nowMs: number): Record<string, unknown> {
  const bundles = CHAT_KINDS.map(({ kind, label, destination }) => {
    const path = eventPathFor(eventId, destination);
    const s = SAMPLES[kind];
    const m: UpdateMessage = { kind, eventId, subject: s.subject, summary: s.summary, recordPath: path ?? "", version: s.version, audience: "team" };
    const c = cleanMessage(m, appUrl);
    if (!path || !c.link) return { kind, label, available: false, reason: "No supported page of this event is available for this example, so it is not shown." };
    const dest = destinationById(destination).label;
    return { kind, label, available: true, destinationLabel: dest, subject: c.subject, summary: c.summary, link: c.link, linkLabel: linkLabelFor(dest), slack: slackFrom(c), teams: teamsFrom(c), dedupeKey: dedupeKey("slack", "local-example", m) };
  });
  return { ok: true, schema: CHAT_SCHEMA, version: CHAT_VERSION, eventId, sample: true, capturedAt: new Date(nowMs).toISOString(), delivery: { senderConnected: false, emailSupported: false }, bundles };
}

/**
 * The origin the CALLER used to reach this app, so a link points back to the same site the person is on. `request.url` can carry an internal host name (a proxy, a dev server answering on 127.0.0.1 but reporting localhost), which would
 * give a link the page itself rightly refuses as another origin. Only a plain `host[:port]` with an http(s) scheme is accepted; anything else falls back to the request's own origin. It is used only to build a link in THIS caller's no-store answer.
 */
export function callerOrigin(request: Request): string {
  const fallback = new URL(request.url).origin;
  const first = (v: string | null) => (v ?? "").split(",")[0].trim();
  const proto = first(request.headers.get("x-forwarded-proto")) || new URL(request.url).protocol.replace(":", "");
  const host = first(request.headers.get("x-forwarded-host")) || first(request.headers.get("host"));
  return (proto === "http" || proto === "https") && /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(host) ? `${proto}://${host}` : fallback;
}
