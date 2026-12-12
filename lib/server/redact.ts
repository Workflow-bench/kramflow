// Inventory KF-289: nothing secret goes into the audit trail, an export or a log. Applied to every audit detail (lib/server/
// activity-log.ts) and available to any log line. It masks by SHAPE (our own token prefixes, bearer headers, JWTs, long hex
// digests, key=value secrets) so a mistake at a call site cannot leak, rather than trusting each caller to remember.

const PATTERNS: [RegExp, string][] = [
  [/\bkf_live_[A-Za-z0-9_-]{8,}/g, "kf_live_[redacted]"],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted-jwt]"],
  [/\b(sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g, "[redacted-key]"],
  [/\b(token|secret|password|passwd|api[_-]?key|authorization|invite_token|token_hash|temp(?:orary)?[_-]?password)(\s*[:=]\s*)(["']?)[^\s"',;&]{3,}/gi, "$1$2$3[redacted]"],
  [/\b[0-9a-f]{40,}\b/gi, "[redacted-digest]"],
];

export function redact(text: string): string {
  let out = text;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

/** Deep copy with every string passed through redact(); used before anything structured is written to a log or export. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map(redactDeep) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, /^(token|secret|password|token_hash|invite_token|api_?key|authorization)$/i.test(k) ? "[redacted]" : redactDeep(v)])) as T;
  return value;
}
