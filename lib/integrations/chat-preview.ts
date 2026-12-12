// The contract of the Chat updates PREVIEW (Settings 09 / U01-U03). Pure and browser-safe (no Node APIs): the server builds the answer (chat-preview-build.ts) and the page validates it with parseChatPreview before
// it believes or shows anything. Nothing here sends, queues, stores or contacts a provider: it is a local example of what a message would look like, built from invented content.
//
// A server answer is believed only when EVERY part is present and consistent: the right event, an explicit sample marker, this schema and version, a valid time, exact sender/email availability, each supported example kind
// exactly once, text that is already in its sanitized form, channel payloads that match that text, and a record link that is a supported destination of THIS event. A missing part is never defaulted to empty, OFF or not-sent.
import { destinationById, type DestinationId } from "@/lib/nav/destinations";
import { cleanText, eventPath, safeEventLink, slackText, teamsText } from "@/lib/integrations/chat-text";

export const CHAT_SCHEMA = "chat-updates-preview";
export const CHAT_VERSION = 1;
export type ChatKind = "plan-issued" | "call-changed" | "requirement-flagged";
export type ChatChannel = "slack" | "teams";
/** The example kinds the formatter supports, each with the registered destination a real message of that kind would open. A kind with no usable destination would be listed as unavailable, never mapped to another page. */
export const CHAT_KINDS: readonly { kind: ChatKind; label: string; destination: DestinationId }[] = [
  { kind: "plan-issued", label: "Plan issued", destination: "plan" },
  { kind: "call-changed", label: "Call changed", destination: "plan" },
  { kind: "requirement-flagged", label: "Requirement flagged", destination: "readiness" },
];
export const CHANNELS: readonly { id: ChatChannel; label: string }[] = [{ id: "slack", label: "Slack" }, { id: "teams", label: "Microsoft Teams" }];
export const MAX_SUBJECT = 120;
export const MAX_SUMMARY = 400;

export interface SlackView { text: string; mrkdwn: false; blocks: Record<string, unknown>[] }
export type ChatBundle =
  | { kind: ChatKind; label: string; available: true; destinationLabel: string; subject: string; summary: string; link: string; linkLabel: string; slack: SlackView; teams: Record<string, unknown>; dedupeKey: string }
  | { kind: ChatKind; label: string; available: false; reason: string };
export interface ChatPreview { eventId: string; capturedAt: string; capturedAtMs: number; bundles: ChatBundle[] }
export type ChatParse = { kind: "ok"; preview: ChatPreview } | { kind: "unexpected"; why: string } | { kind: "invalid" };

/** The label of the link: names THIS event's destination so nobody takes it for a practice copy. */
export const linkLabelFor = (destinationLabel: string) => `Open ${destinationLabel} for this event`;
export const eventPathFor = (eventId: string, destination: DestinationId) => eventPath(eventId, destinationById(destination).path);

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const nstr = (x: unknown, max = 600): x is string => typeof x === "string" && x.trim() !== "" && x.length <= max;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function parseBundle(x: unknown, eventId: string, origin: string | undefined): ChatBundle | null {
  if (!isObj(x)) return null;
  const meta = CHAT_KINDS.find((k) => k.kind === x.kind);
  if (!meta || x.label !== meta.label || typeof x.available !== "boolean") return null;
  if (x.available === false) return nstr(x.reason, 300) ? { kind: meta.kind, label: meta.label, available: false, reason: x.reason } : null;
  if (!nstr(x.subject, 400) || !nstr(x.summary, 1200) || !nstr(x.link, 300) || !nstr(x.linkLabel, 120) || !nstr(x.destinationLabel, 60) || typeof x.dedupeKey !== "string" || !/^[0-9a-f]{40}$/.test(x.dedupeKey)) return null;
  const subject = x.subject, summary = x.summary, link = x.link;
  // Already in sanitized form: showing or copying it again can never reveal a value the sanitizer would hide.
  if (cleanText(subject, MAX_SUBJECT) !== subject || cleanText(summary, MAX_SUMMARY) !== summary) return null;
  let linkOrigin: string;
  try { linkOrigin = new URL(link).origin; } catch { return null; }
  if (origin && linkOrigin !== origin) return null;
  if (safeEventLink(link, eventId, linkOrigin) !== link) return null;
  if (!link.endsWith(eventPathFor(eventId, meta.destination) ?? "\0")) return null; // this kind's destination, not another page
  if (x.destinationLabel !== destinationById(meta.destination).label || x.linkLabel !== linkLabelFor(destinationById(meta.destination).label)) return null;
  // The channel payloads must be exactly the sanitized text and link (checked against the same encoders the server uses), so what is shown, copied and exported cannot differ.
  const s = x.slack, t = x.teams;
  if (!isObj(s) || s.mrkdwn !== false || s.text !== slackText(`${subject}: ${summary}`) || !Array.isArray(s.blocks)) return null;
  const sb = s.blocks;
  if (!same(sb[0], { type: "header", text: { type: "plain_text", text: slackText(subject), emoji: false } }) || !same(sb[1], { type: "section", text: { type: "plain_text", text: slackText(summary), emoji: false } })
    || !same(sb[2], { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open in KramFlow", emoji: false }, url: link }] }) || sb.length !== 3) return null;
  const expectTeams = { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: { type: "AdaptiveCard", version: "1.4", fallbackText: `${subject}: ${summary}`, speak: `${subject}. ${summary}`,
    body: [{ type: "TextBlock", weight: "Bolder", text: teamsText(subject), wrap: true }, { type: "TextBlock", text: teamsText(summary), wrap: true }], actions: [{ type: "Action.OpenUrl", title: "Open in KramFlow", url: link }] } }] };
  if (!isObj(t) || !same(t, expectTeams)) return null;
  return { kind: meta.kind, label: meta.label, available: true, destinationLabel: x.destinationLabel, subject, summary, link, linkLabel: x.linkLabel, slack: s as unknown as SlackView, teams: t, dedupeKey: x.dedupeKey };
}

/**
 * Returns the validated preview, `unexpected` when the answer says a sender or email exists (this page cannot confirm or use that, so it must not keep saying OFF), or `invalid` for anything missing, malformed or
 * contradictory. `origin` (when the page knows its own http(s) origin) must be the origin of every record link.
 */
export function parseChatPreview(raw: unknown, eventId: string, origin?: string): ChatParse {
  if (!isObj(raw) || raw.ok !== true || raw.schema !== CHAT_SCHEMA || raw.version !== CHAT_VERSION || raw.eventId !== eventId || raw.sample !== true) return { kind: "invalid" };
  if (typeof raw.capturedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(raw.capturedAt)) return { kind: "invalid" };
  const capturedAtMs = Date.parse(raw.capturedAt);
  if (!Number.isFinite(capturedAtMs) || capturedAtMs <= 0) return { kind: "invalid" };
  const d = raw.delivery;
  if (!isObj(d) || typeof d.senderConnected !== "boolean" || typeof d.emailSupported !== "boolean") return { kind: "invalid" };
  if (d.senderConnected || d.emailSupported) return { kind: "unexpected", why: d.senderConnected ? "The answer says a chat sender is connected." : "The answer says email is supported." };
  if (!Array.isArray(raw.bundles) || raw.bundles.length !== CHAT_KINDS.length) return { kind: "invalid" };
  const bundles: ChatBundle[] = [];
  for (const meta of CHAT_KINDS) {
    const hit = raw.bundles.filter((b) => isObj(b) && b.kind === meta.kind);
    if (hit.length !== 1) return { kind: "invalid" };
    const b = parseBundle(hit[0], eventId, origin);
    if (!b) return { kind: "invalid" };
    bundles.push(b);
  }
  return { kind: "ok", preview: { eventId, capturedAt: raw.capturedAt, capturedAtMs, bundles } };
}

/** The text a person copies: one readable block from the SAME sanitized bundle that is shown. Copying is not sending. */
export function sampleText(b: Extract<ChatBundle, { available: true }>): string {
  return `${b.subject}\n${b.summary}\n${b.linkLabel}: ${b.link}`;
}
/** The technical export of the selected channel, from the same bundle: exactly what the formatter produced for that channel plus the local identity key. */
export function technicalText(b: Extract<ChatBundle, { available: true }>, channel: ChatChannel): string {
  return JSON.stringify({ channel, payload: channel === "slack" ? b.slack : b.teams, localIdentityKey: b.dedupeKey, note: "Example only. Nothing was sent, queued or stored." }, null, 2);
}

/** Explanatory examples of delivery states a FUTURE sender might report. None of these exists today; they are not records of any message. */
export const STATE_EXAMPLES: readonly { id: string; label: string; text: string }[] = [
  { id: "waiting", label: "Waiting to be handed over", text: "A message saved locally that no provider has received yet." },
  { id: "accepted", label: "Accepted by the provider", text: "The provider said it received the message. That does not mean anyone saw, read or acted on it." },
  { id: "rejected", label: "Rejected by the provider", text: "The provider answered with a clear refusal. The destination or content needs a person's attention before anything is tried again." },
  { id: "unknown", label: "Outcome unknown", text: "No clear answer came back after the message may have been handed over, for example a lost reply or a timeout. It may or may not have arrived, so sending it again without checking could duplicate it." },
];
/** What a person or owner must decide and build before delivery can be turned on. Proposed defaults are proposals, not settings. */
export const BEFORE_DELIVERY: readonly { id: string; label: string; text: string; proposed?: string }[] = [
  { id: "owner", label: "Responsible account", text: "Who owns the sending account, and who is told when it fails." },
  { id: "providers", label: "Providers and destinations", text: "Which services are supported (Slack, Teams, email) and which channels or people may receive messages.", proposed: "Proposed: start with one test channel in one service." },
  { id: "audience", label: "Audience and data policy", text: "What each audience may see, and what must never be sent. Masking hides only a few recognised patterns; it is not a privacy guarantee." },
  { id: "credentials", label: "Credentials and security", text: "Where webhook or app credentials are kept, who can rotate them, and which hosts are approved. No address or secret is asked for here." },
  { id: "retry", label: "Retry and repeat evidence", text: "How a lost or unclear answer is treated, how a repeated message is prevented, and proof of both before real use." },
  { id: "rollout", label: "Pilot and rollout", text: "A limited pilot with a stop condition before any event relies on it.", proposed: "Proposed: a pilot event with a named owner and a way to turn it off." },
];
