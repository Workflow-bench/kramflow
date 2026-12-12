import { NextResponse } from "next/server";
import { requireAuthUser } from "@/lib/server/require-auth";
import { supabaseServer } from "@/lib/supabase/server";
import { ACCOUNT_SCHEMA, ACCOUNT_VERSION, LIST_LIMIT, REVOKE_ONE_REASON, UNAVAILABLE_NOTES, describeUserAgent, type AccountDirectory, type SessionEntry } from "@/lib/auth/account-sessions";

// GET: the SIGNED-IN CALLER's own account state (KF-294, Settings 10). Never another account's, never an event's collaborators. The caller is the verified user (getUser, a round trip to the sign-in service), and the list comes from
// public.my_auth_sessions_v2(), a read-only helper that filters by that same verified identity inside the database. There is no id parameter and no POST/DELETE here: a person can only ever read their own list, and nothing is
// changed by reading. Every answer, including a refusal, is no-store.
// The list is a native sign-in SESSION list reduced to an allowlist (id, times, two words from the browser's own report, current marker). No address, token or raw row leaves the server.
const NO_STORE = { "Cache-Control": "no-store" } as const;
const MISSING = new Set(["PGRST202", "42883"]); // the function is not installed (PostgREST schema cache / Postgres undefined_function)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A timestamp as Postgres/PostgREST renders timestamptz: ISO date, time, optional fraction, then Z or an offset. Anything else is malformed, not "unknown".
const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)$/;
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** One raw row, validated BEFORE it is mapped. An explicit SQL NULL (JSON null) is an unknown time/user-agent; a missing key, a wrong type or a non-null value that is not a real timestamp makes the whole answer unreadable. */
function readRow(r: unknown): { id: string; started: number | null; refreshed: number | null; expires: number | null; ua: string | null; current: boolean; total: number } | null {
  if (!isObj(r)) return null;
  for (const k of ["session_id", "started_at", "refreshed_at", "expires_at", "user_agent", "is_current", "total_count"]) if (!(k in r)) return null;
  if (typeof r.session_id !== "string" || !UUID.test(r.session_id) || typeof r.is_current !== "boolean") return null;
  const time = (v: unknown): number | null | undefined => { if (v === null) return null; if (typeof v !== "string" || !ISO.test(v)) return undefined; const t = Date.parse(v.includes("T") ? v : v.replace(" ", "T")); return Number.isFinite(t) ? t : undefined; };
  const started = time(r.started_at), refreshed = time(r.refreshed_at), expires = time(r.expires_at);
  if (started === undefined || refreshed === undefined || expires === undefined) return null;
  if (r.user_agent !== null && typeof r.user_agent !== "string") return null;
  const total = typeof r.total_count === "number" ? r.total_count : typeof r.total_count === "string" && /^\d+$/.test(r.total_count) ? Number(r.total_count) : NaN; // bigint can arrive as a string
  if (!Number.isInteger(total) || total < 1) return null;
  return { id: r.session_id, started, refreshed, expires, ua: r.user_agent as string | null, current: r.is_current, total };
}

export async function GET() {
  const auth = await requireAuthUser();
  if (auth instanceof NextResponse) { auth.headers.set("Cache-Control", "no-store"); return auth; }
  const supabase = await supabaseServer();
  // Only the v2 helper is read: it reports the account's TOTAL and always includes the caller's own current session. The first helper is capped and silent about it, so it is never used.
  const { data, error } = await supabase.rpc("my_auth_sessions_v2");
  const unreadable = () => NextResponse.json({ ok: false, error: "The session list couldn't be read." }, { status: 503, headers: NO_STORE });
  let directory: AccountDirectory;
  if (error) {
    if (!MISSING.has(String((error as { code?: unknown }).code ?? ""))) return unreadable();
    directory = { available: false, reason: "not_installed", note: UNAVAILABLE_NOTES.not_installed };
  } else {
    if (!Array.isArray(data)) return unreadable();
    const rows = data.map(readRow);
    if (rows.some((r) => r === null)) return unreadable();
    const ok = rows as NonNullable<(typeof rows)[number]>[];
    const total = ok.length ? ok[0].total : 0;
    if (ok.some((r) => r.total !== total) || new Set(ok.map((r) => r.id)).size !== ok.length || total < ok.length || ok.length > LIST_LIMIT + 1) return unreadable(); // rows that disagree about the total, or repeat a session, are not a list
    const entries: SessionEntry[] = ok.map((r) => ({ sessionId: r.id, ...describeUserAgent(r.ua), startedAtMs: r.started, refreshedAtMs: r.refreshed, expiresAtMs: r.expires, current: r.current }));
    directory = { available: true, complete: total === entries.length, total, currentVerified: entries.some((e) => e.current), entries };
  }
  return NextResponse.json({
    ok: true, schema: ACCOUNT_SCHEMA, version: ACCOUNT_VERSION, accountId: auth.user.id, capturedAt: new Date().toISOString(), directory,
    capabilities: { signOutHere: true, signOutEverywhere: true, revokeOne: { available: false, reason: REVOKE_ONE_REASON } },
  }, { headers: NO_STORE });
}
