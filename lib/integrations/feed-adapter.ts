// A generic READ-ONLY JSON feed connector (KF-302, 317, 320). Many operational systems can publish an export; this adapter reads one, normalises it to SourceRecords with the
// source's own stable ids and a deep link, and feeds the sync engine. It is deliberately NOT a Rentman/Flex/LASSO client: whether those APIs are available to a given customer
// is an entitlement question to answer with the customer (see the decision bundle). Setup is typed and testable: validate, then dry run, before anything is saved or scheduled.
import type { FetchResult, SourceRecord, Transport } from "@/lib/integrations/sync";

export interface FeedConfig {
  url: string;
  /** The ONLY hostnames this connector may call. Exact match. */
  allowedHosts: string[];
  /** Name of a server-side secret reference; the value is looked up at call time and never stored in config or logs. */
  secretRef?: string | null;
  idField: string;
  versionField: string;
  updatedAtField: string;
  deletedField?: string | null;
  /** Deep link per record: a template using {id}. Must be https on an allowed host. */
  linkTemplate?: string | null;
  /** Fields copied into the local snapshot (everything else in the source record is dropped). */
  fields: string[];
}
export const MAX_RESPONSE_BYTES = 2_000_000;
export const REQUEST_TIMEOUT_MS = 10_000;
export const MAX_PAGE_RECORDS = 500;

const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.corp|.*\.home)$/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
/** Whether a hostname could reach our own network. Names only: IP literals are refused outright, so there is nothing to resolve or rebind. */
export function isUnsafeHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return !h || h.includes(":") || IPV4.test(h) || PRIVATE_HOST.test(h) || !h.includes(".") || /^\d+$/.test(h.replace(/\./g, ""));
}
export function validateFeedConfig(input: unknown): { ok: true; value: FeedConfig } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const o = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const s = (k: string, max = 200) => (typeof o[k] === "string" && (o[k] as string).trim() && (o[k] as string).length <= max ? (o[k] as string).trim() : null);
  let url: URL | null = null;
  try { url = new URL(String(o.url ?? "")); } catch { errors.url = "Enter a full https address."; }
  if (url) {
    if (url.protocol !== "https:") errors.url = "Only https addresses are allowed.";
    else if (url.username || url.password) errors.url = "Don't put a username or password in the address.";
    else if (url.port && url.port !== "443") errors.url = "Only the standard https port is allowed.";
    else if (isUnsafeHost(url.hostname)) errors.url = "That address points inside a network, not at a public service.";
  }
  const hosts = Array.isArray(o.allowedHosts) ? (o.allowedHosts as unknown[]).filter((h): h is string => typeof h === "string").map((h) => h.trim().toLowerCase()) : [];
  if (hosts.length === 0 || hosts.length > 5 || hosts.some((h) => isUnsafeHost(h) || h.includes("*") || h.includes("/"))) errors.allowedHosts = "List 1 to 5 exact public host names this connector may call.";
  else if (url && !errors.url && !hosts.includes(url.hostname.toLowerCase())) errors.url = "The address must be on one of the allowed hosts.";
  const idField = s("idField", 60), versionField = s("versionField", 60), updatedAtField = s("updatedAtField", 60);
  if (!idField) errors.idField = "Name the field that holds the source's own id."; if (!versionField) errors.versionField = "Name the field that holds the version."; if (!updatedAtField) errors.updatedAtField = "Name the field that holds the last-updated time.";
  const fields = Array.isArray(o.fields) ? (o.fields as unknown[]).filter((f): f is string => typeof f === "string" && /^[A-Za-z0-9_.-]{1,60}$/.test(f)) : [];
  if (fields.length === 0 || fields.length > 40) errors.fields = "Choose 1 to 40 fields to copy.";
  const secretRef = o.secretRef === undefined || o.secretRef === null || o.secretRef === "" ? null : typeof o.secretRef === "string" && /^[A-Z][A-Z0-9_]{2,60}$/.test(o.secretRef) ? o.secretRef : (errors.secretRef = "A secret reference is upper-case letters, digits and underscores.", null);
  let linkTemplate: string | null = null;
  if (o.linkTemplate) {
    try { const l = new URL(String(o.linkTemplate).replace("{id}", "x")); if (l.protocol !== "https:" || !hosts.includes(l.hostname.toLowerCase())) errors.linkTemplate = "The deep link must be https on an allowed host."; else linkTemplate = String(o.linkTemplate); } catch { errors.linkTemplate = "That isn't a valid link template."; }
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { url: url!.toString(), allowedHosts: hosts, secretRef, idField: idField!, versionField: versionField!, updatedAtField: updatedAtField!, deletedField: s("deletedField", 60), linkTemplate, fields } };
}

/** What an event owner may enter (F1). No host, no address, no secret: those come only from the server-installed destination the `binding` names. */
export interface FeedSetup { binding: string; path: string; idField: string; versionField: string; updatedAtField: string; deletedField?: string | null; linkPath?: string | null; fields: string[] }
export interface BoundDestination { key: string; host: string; secretRef: string | null }
const BINDING_KEY = /^[a-z][a-z0-9_-]{1,39}$/;
const SAFE_PATH = /^\/[A-Za-z0-9._~\-/]{0,198}$/;
const okPath = (p: string) => SAFE_PATH.test(p) && !p.includes("//") && !p.split("/").some((x) => x === "." || x === "..");
export function validateFeedSetup(input: unknown): { ok: true; value: FeedSetup } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const o = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  for (const k of ["url", "allowedHosts", "secretRef", "host"]) if (o[k] !== undefined && o[k] !== null && o[k] !== "") errors[k] = "Addresses and secrets are installed on the server for this event. Choose an installed destination instead.";
  const s = (k: string, max = 60) => (typeof o[k] === "string" && (o[k] as string).trim() && (o[k] as string).length <= max ? (o[k] as string).trim() : null);
  const binding = s("binding", 40);
  if (!binding || !BINDING_KEY.test(binding)) errors.binding = "Choose one of the destinations installed for this event.";
  const path = typeof o.path === "string" ? o.path.trim() : "";
  if (!okPath(path)) errors.path = "Enter a path that starts with / (letters, digits and - _ . ~ / only, no .. or //).";
  const idField = s("idField"), versionField = s("versionField"), updatedAtField = s("updatedAtField");
  if (!idField) errors.idField = "Name the field that holds the source's own id."; if (!versionField) errors.versionField = "Name the field that holds the version."; if (!updatedAtField) errors.updatedAtField = "Name the field that holds the last-updated time.";
  const fields = Array.isArray(o.fields) ? (o.fields as unknown[]).filter((f): f is string => typeof f === "string" && /^[A-Za-z0-9_.-]{1,60}$/.test(f)) : [];
  if (fields.length === 0 || fields.length > 40) errors.fields = "Choose 1 to 40 fields to copy.";
  let linkPath: string | null = null;
  if (o.linkPath) { const lp = String(o.linkPath); if (!lp.startsWith("/") || lp.includes("//") || lp.includes("..") || !/^[A-Za-z0-9._~\-/{}]{1,200}$/.test(lp)) errors.linkPath = "The deep link must be a path on the destination, like /jobs/{id}."; else linkPath = lp; }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { binding: binding!, path, idField: idField!, versionField: versionField!, updatedAtField: updatedAtField!, deletedField: s("deletedField"), linkPath, fields } };
}
/** Combine the owner's setup with the server's installed destination into the config the transport uses. The host and secret reference can only come from `dest`. */
export function resolveFeedConfig(setup: FeedSetup, dest: BoundDestination): FeedConfig {
  return { url: `https://${dest.host}${setup.path}`, allowedHosts: [dest.host], secretRef: dest.secretRef, idField: setup.idField, versionField: setup.versionField, updatedAtField: setup.updatedAtField, deletedField: setup.deletedField ?? null, linkTemplate: setup.linkPath ? `https://${dest.host}${setup.linkPath}` : null, fields: setup.fields };
}

export interface FeedDeps { fetch: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>; getSecret: (ref: string) => string | null }
const get = (o: Record<string, unknown>, path: string): unknown => path.split(".").reduce<unknown>((a, k) => (a && typeof a === "object" ? (a as Record<string, unknown>)[k] : undefined), o);

export function normalizeRecord(cfg: FeedConfig, raw: unknown): SourceRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = get(r, cfg.idField), version = get(r, cfg.versionField), updatedAt = get(r, cfg.updatedAtField);
  if ((typeof id !== "string" && typeof id !== "number") || typeof version !== "number" || typeof updatedAt !== "string") return null;
  const data: Record<string, unknown> = {};
  for (const f of cfg.fields) { const v = get(r, f); if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null) data[f] = typeof v === "string" ? v.slice(0, 2000) : v; }
  return { id: String(id), version, updatedAt, deleted: cfg.deletedField ? get(r, cfg.deletedField) === true : false, data, link: cfg.linkTemplate ? cfg.linkTemplate.replace("{id}", encodeURIComponent(String(id))) : undefined };
}

/** The transport the sync engine uses. Every failure is classified: retryable (network, timeout, 5xx, 408), rate limited (429 with Retry-After) or permanent (auth, not found, bad shape). */
export function feedTransport(cfg: FeedConfig, deps: FeedDeps): Transport {
  return {
    async fetchPage(cursor, since): Promise<FetchResult> {
      const u = new URL(cfg.url);
      if (!cfg.allowedHosts.includes(u.hostname.toLowerCase())) return { kind: "error", status: 0, retryable: false, message: "Blocked: the address is not on the allowed hosts." };
      if (cursor) u.searchParams.set("cursor", cursor);
      if (since) u.searchParams.set("updated_since", since);
      const headers: Record<string, string> = { Accept: "application/json" };
      if (cfg.secretRef) { const secret = deps.getSecret(cfg.secretRef); if (!secret) return { kind: "error", status: 0, retryable: false, message: "The connector's secret is not configured on the server." }; headers.Authorization = `Bearer ${secret}`; }
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
      try {
        const res = await deps.fetch(u.toString(), { headers, signal: ctl.signal });
        if (res.status >= 300 && res.status < 400) return { kind: "error", status: res.status, retryable: false, message: "The source tried to redirect. Redirects are refused." };
        if (res.status === 429) return { kind: "rate_limited", retryAfterSeconds: Math.max(1, Math.min(3600, Number(res.headers.get("retry-after")) || 5)) };
        if (res.status === 408 || res.status >= 500) return { kind: "error", status: res.status, retryable: true, message: `The source answered ${res.status}.` };
        if (res.status >= 400) return { kind: "error", status: res.status, retryable: false, message: res.status === 401 || res.status === 403 ? "The source refused the credentials." : `The source answered ${res.status}.` };
        const text = await res.text();
        if (text.length > MAX_RESPONSE_BYTES) return { kind: "error", status: res.status, retryable: false, message: "The response was larger than the limit." };
        let body: unknown;
        try { body = JSON.parse(text); } catch { return { kind: "error", status: res.status, retryable: false, message: "The response was not JSON." }; }
        const b = body as { records?: unknown; next_cursor?: unknown };
        if (!b || !Array.isArray(b.records) || b.records.length > MAX_PAGE_RECORDS) return { kind: "error", status: res.status, retryable: false, message: "The response did not have the expected shape." };
        const records = b.records.map((r) => normalizeRecord(cfg, r)).filter((r): r is SourceRecord => r !== null);
        return { kind: "ok", page: { records, nextCursor: typeof b.next_cursor === "string" && b.next_cursor ? b.next_cursor : null } };
      } catch (e) {
        return { kind: "error", status: 0, retryable: true, message: e instanceof Error && e.name === "AbortError" ? "The source took too long to answer." : "Couldn't reach the source." };
      } finally { clearTimeout(timer); }
    },
  };
}

/** Dry run for setup: read the FIRST page only and report what would be copied, or the first problem, without saving or scheduling anything. */
export async function dryRun(cfg: FeedConfig, deps: FeedDeps): Promise<{ ok: true; records: number; hasMore: boolean; sample: SourceRecord[] } | { ok: false; message: string; retryable: boolean }> {
  const r = await feedTransport(cfg, deps).fetchPage(null, null);
  if (r.kind === "ok") return { ok: true, records: r.page.records.length, hasMore: r.page.nextCursor !== null, sample: r.page.records.slice(0, 3) };
  return { ok: false, message: r.kind === "rate_limited" ? "The source is rate limiting. Try again shortly." : r.message, retryable: r.kind === "rate_limited" || r.retryable };
}
