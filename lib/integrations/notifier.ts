// Non-critical updates through communication tools (KF-308). Slack/Teams incoming webhooks and email are reached only through the durable outbox, never from a live command.
// Each message is SCOPED (only what that audience may see), fully SANITIZED, and LINKED to a supported destination of its own event. It carries a stable local identity key. STATUS: these are formatting rules and
// states of a prepared queue; NO sender, retry worker or delivery history exists, so nothing here is a claim that anything was delivered. "Accepted" never means read, and nothing time-critical travels this way.
import { createHash } from "node:crypto";
import { cleanText, safeEventLink, slackText, teamsText } from "@/lib/integrations/chat-text";

export type Channel = "slack" | "teams" | "email";
export type DeliveryStatus = "queued" | "sent" | "failed" | "dead";
export interface UpdateMessage { kind: "plan-issued" | "call-changed" | "requirement-flagged"; eventId: string; subject: string; summary: string; recordPath: string; version: number; audience: "team" | "public" }

/** A LOCAL identity for a message: the same message about the same record at the same version gives the same key. At most it lets a future queue refuse to INSERT the same row twice; it is not, and cannot establish, exactly-once delivery to a provider (a lost reply after the provider accepted a message cannot be told apart from a failure). */
export const dedupeKey = (channel: Channel, destinationId: string, m: Pick<UpdateMessage, "kind" | "eventId" | "recordPath" | "version">) => createHash("sha256").update([channel, destinationId, m.kind, m.eventId, m.recordPath, m.version].join("|")).digest("hex").slice(0, 40);

export const MAX_SUBJECT = 120;
export const MAX_SUMMARY = 400;
/** A contact-shaped value never goes into a chat message: emails, phone numbers, web addresses and channel-wide mentions are masked, whoever the destination is. A limited pattern policy, not a promise that all personal data is removed (see chat-text.ts). */
export function scrub(text: string): string {
  return cleanText(text, MAX_SUMMARY);
}

/** The ONE sanitized form of a message. Every channel payload, the readable preview and every copy come from this single value; nothing is rebuilt from the raw message afterwards. `link` is null when the record path is not a supported destination of THIS event. */
export interface CleanMessage { subject: string; summary: string; link: string | null }
export function cleanMessage(m: UpdateMessage, appUrl: string): CleanMessage {
  return { subject: cleanText(m.subject, MAX_SUBJECT), summary: cleanText(m.summary, MAX_SUMMARY), link: safeEventLink(m.recordPath, m.eventId, appUrl) };
}
export interface SlackPayload { text: string; mrkdwn: false; blocks: Record<string, unknown>[] }
export function slackFrom(c: CleanMessage): SlackPayload {
  // plain_text objects and mrkdwn:false: no *bold*, :emoji: or mention parsing; & < > are entity-encoded (Slack's documented control characters) so <!channel> or <https://x|y> cannot form.
  const blocks: Record<string, unknown>[] = [
    { type: "header", text: { type: "plain_text", text: slackText(c.subject), emoji: false } },
    { type: "section", text: { type: "plain_text", text: slackText(c.summary), emoji: false } },
  ];
  if (c.link) blocks.push({ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open in KramFlow", emoji: false }, url: c.link }] });
  return { text: slackText(`${c.subject}: ${c.summary}`), mrkdwn: false, blocks };
}
export function teamsFrom(c: CleanMessage): Record<string, unknown> {
  const content: Record<string, unknown> = {
    type: "AdaptiveCard", version: "1.4", fallbackText: `${c.subject}: ${c.summary}`, speak: `${c.subject}. ${c.summary}`,
    body: [{ type: "TextBlock", weight: "Bolder", text: teamsText(c.subject), wrap: true }, { type: "TextBlock", text: teamsText(c.summary), wrap: true }],
  };
  if (c.link) content.actions = [{ type: "Action.OpenUrl", title: "Open in KramFlow", url: c.link }];
  return { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content }] };
}
export function slackPayload(m: UpdateMessage, appUrl: string): SlackPayload { return slackFrom(cleanMessage(m, appUrl)); }
export function teamsPayload(m: UpdateMessage, appUrl: string): Record<string, unknown> { return teamsFrom(cleanMessage(m, appUrl)); }
/** Only an https webhook on a host the owner approved. Anything else is refused before any request is made. */
export function validateWebhookTarget(url: string, approvedHosts: readonly string[]): { ok: true } | { ok: false; reason: string } {
  let u: URL;
  try { u = new URL(url); } catch { return { ok: false, reason: "Not a valid address." }; }
  if (u.protocol !== "https:" || u.username || u.password) return { ok: false, reason: "Use a plain https address." };
  return approvedHosts.map((h) => h.toLowerCase()).includes(u.hostname.toLowerCase()) ? { ok: true } : { ok: false, reason: "That host is not approved for notifications." };
}
/** What a provider answer means. 2xx = the provider accepted it (not that anyone saw it); 429/5xx retry; other 4xx is permanent. */
export function classifyDelivery(status: number): { status: DeliveryStatus; retry: boolean } {
  if (status >= 200 && status < 300) return { status: "sent", retry: false };
  if (status === 429 || status === 408 || status >= 500) return { status: "failed", retry: true };
  return { status: "dead", retry: false };
}
export const STATUS_TEXT: Record<DeliveryStatus, string> = { queued: "Waiting to be sent.", sent: "Accepted by the service. It does not mean anyone read it.", failed: "Sending failed; it will be tried again.", dead: "Could not be sent and will not be tried again. Check the destination." };
