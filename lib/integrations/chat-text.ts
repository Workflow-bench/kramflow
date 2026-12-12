// Pure text and link rules for non-critical chat messages (Settings 09 / U03). No Node APIs, no network, no storage: the server formatter AND the browser's validation of a server answer both import this file, so
// both apply the SAME rules to the same text.
//
// WHAT THIS DOES NOT PROMISE. Masking is a limited pattern policy: it hides email-shaped values, phone-shaped digit runs, web addresses and channel-wide mention words. A name, a street, a free-text
// description of a person or any value written in an unusual shape is NOT recognised. Do not put real personal data in a message because it "will be masked". The settings page says so too.
import { DESTINATIONS } from "@/lib/nav/destinations";

const INVISIBLE = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u2069\\ufeff]", "g");
const URLS = /\b(?:https?:\/\/|www\.)\S+/gi;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(\+?\d[\d\s().-]{7,}\d)/g;
const MENTION = /(^|[^\w])@(channel|here|everyone|all)\b/gi;
export const HIDDEN = { email: "[email hidden]", number: "[number hidden]", link: "[link hidden]", mention: "[mention hidden]" } as const;

/** Hide the contact-shaped and link-shaped values this policy recognises. Order matters: a web address may contain an email-shaped part. */
export function maskContacts(text: string): string {
  return text.replace(URLS, HIDDEN.link).replace(EMAIL, HIDDEN.email).replace(PHONE, HIDDEN.number).replace(MENTION, (_m, pre: string) => `${pre}${HIDDEN.mention}`);
}

/** Code-point bound with an ellipsis, so a long title is shortened visibly instead of being cut mid-character or mid-token. A text within the bound is returned unchanged. */
export function boundText(text: string, max: number): string {
  const cps = [...text];
  return cps.length <= max ? text : `${cps.slice(0, Math.max(0, max - 1)).join("").trimEnd()}…`;
}

/**
 * ONE human-readable value, made safe to show, copy or send: control, bidi-override and zero-width characters removed, line breaks and runs of space collapsed, recognised contact values masked, then bounded.
 * Safe punctuation (&, quotes, parentheses, hyphens, markup-looking characters) is KEPT here; each channel encodes it for itself (slackText / teamsText below), so "Q&A" stays "Q&A".
 */
export function cleanText(text: string, max: number): string {
  const flat = String(text).replace(INVISIBLE, (c) => ("\n\r\t\u2028".includes(c) ? " " : "")).replace(/\s+/g, " ").trim();
  return boundText(maskContacts(flat), max);
}

/** Slack's documented control characters: & < > are converted to entities so a mention, link or channel reference cannot be formed from text. The top-level `mrkdwn: false` and plain_text blocks stop formatting. */
export const slackText = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Teams card text: TextBlock renders a small markdown subset (bold, italic, lists, links). Backslash-escape the characters that start it so the text reads as typed. HTML is not rendered by TextBlock. */
export const teamsText = (t: string) => t.replace(/([\\*_`[\]~#>|])/g, "\\$1");

// ---- Links -------------------------------------------------------------------------------------------------------------------------------------
// A record link is built by the SERVER from this event's id and a registered destination, and checked again here. It is never accepted from a caller as a free address.
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SEG = /^[A-Za-z0-9._~-]+$/;
/** Destination paths below /e/[eventId] that a chat message may link to: every registered in-app destination that opens in this window, plus the two issued-plan pages under Plan. */
export const LINKABLE_PATHS: readonly string[] = [...DESTINATIONS.filter((d) => !d.external).map((d) => d.path), "/operator/cue-sheet/issues", "/operator/cue-sheet/report"];

/** The path below the origin for one event destination, or null when the event id is not a plain id or the suffix is not a supported destination. */
export function eventPath(eventId: string, suffix: string): string | null {
  if (!SAFE_ID.test(eventId) || !LINKABLE_PATHS.includes(suffix)) return null;
  return `/e/${eventId}${suffix}`;
}

/** An http(s) origin with no credentials, path, query or fragment; anything else is null. */
export function plainOrigin(appUrl: string): string | null {
  try {
    const u = new URL(appUrl);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return null;
    return u.origin;
  } catch { return null; }
}

/**
 * The ONLY accepted form of a record link: `origin + /e/<this event>/<supported destination>`. Rejects another event, an external or protocol-relative address, credentials, a script/data URL, a backslash,
 * dot segments, an encoded slash, a query or a fragment. `target` is a full address (server-built) or a path; `expectedOrigin` (when known) must be the address's own origin.
 */
export function safeEventLink(target: string, eventId: string, appUrl: string): string | null {
  const origin = plainOrigin(appUrl);
  if (!origin || typeof target !== "string" || target.length > 300 || /[\\\s\x00-\x1f]/.test(target) || /%2f|%5c|%00/i.test(target)) return null;
  let path: string;
  if (target.startsWith("/")) { if (target.startsWith("//")) return null; path = target; }
  else { let u: URL; try { u = new URL(target); } catch { return null; } if (u.origin !== origin || u.username || u.password || u.search || u.hash) return null; path = u.pathname; }
  if (path.includes("?") || path.includes("#")) return null;
  const m = /^\/e\/([^/]+)(\/.+)$/.exec(path);
  if (!m || m[1] !== eventId || !SAFE_ID.test(m[1])) return null;
  if (m[2].split("/").slice(1).some((s) => !SEG.test(s) || s === "." || s === "..")) return null;
  return LINKABLE_PATHS.includes(m[2]) ? `${origin}${path}` : null;
}
