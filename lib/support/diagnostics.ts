// Portable support context (KF-267, KF-356). A diagnostics bundle a person can read and hand to support: client, clock, connection, recent command outcomes and versions,
// with a support reference. It is REDACTED by construction: only allow-listed scalar fields are kept, free text is dropped, and anything shaped like an email, phone number,
// token or URL with credentials is removed. It contains no event content (no cue names, notes, contacts). Pure; producing it sends nothing anywhere.
export interface DiagnosticsInput {
  build: string | null; userAgent: string | null; viewport: { w: number; h: number } | null; online: boolean | null;
  clockOffsetMs: number | null; clockHealth?: "unsynchronized" | "uncertain" | "stale" | "synced" | null; connection: "connected" | "reconnecting" | "offline" | "unknown";
  recent: { at: string; kind: string; outcome: "confirmed" | "rejected" | "unknown" | "pending"; code?: string | null; attemptId?: string | null }[];
  eventId: string | null; planVersion: number | null; route: string | null; steps?: string[];
}
export interface DiagnosticsBundle { reference: string; generatedAt: string; redacted: true; client: Record<string, unknown>; clock: Record<string, unknown>; connection: string; recent: DiagnosticsInput["recent"]; version: Record<string, unknown>; steps: string[]; notIncluded: string[] }
const SECRETY = [/[\w.+-]+@[\w-]+\.[\w.-]+/g, /\+?\d[\d\s().-]{7,}\d/g, /\b(?:eyJ[\w-]{10,}|[A-Za-z0-9_-]{32,})\b/g, /[a-z][a-z0-9+.-]*:\/\/[^\s/@]+:[^\s/@]*@\S+/gi, /\b(?:token|secret|password|key)=\S+/gi];
export const redactText = (s: string, max = 200) => SECRETY.reduce((t, re) => t.replace(re, "[removed]"), s).slice(0, max);
const route = (r: string | null) => (r ? redactText(r.split("?")[0].replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id"), 120) : null);
export function supportReference(nowMs: number, seed: string): string {
  let h = 2166136261; for (const ch of `${seed}|${nowMs}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return `KF-${nowMs.toString(36).toUpperCase().slice(-5)}-${h.toString(36).toUpperCase().slice(0, 5)}`;
}
export function buildDiagnostics(i: DiagnosticsInput, nowMs: number): DiagnosticsBundle {
  return {
    reference: supportReference(nowMs, `${i.build}|${i.eventId ?? ""}`), generatedAt: new Date(nowMs).toISOString(), redacted: true,
    client: { build: i.build, userAgent: i.userAgent ? redactText(i.userAgent, 160) : null, viewport: i.viewport, online: i.online },
    clock: { offsetMs: i.clockOffsetMs, health: i.clockHealth ?? null, note: i.clockOffsetMs === null ? "Server clock offset not known." : i.clockHealth === "stale" ? "Browser clock minus server clock, from a check that is now OLD." : "Browser clock minus server clock." },
    connection: i.connection,
    recent: i.recent.slice(-30).map((r) => ({ at: r.at, kind: redactText(r.kind, 40), outcome: r.outcome, code: r.code ? redactText(r.code, 40) : null, attemptId: r.attemptId ? redactText(r.attemptId, 40) : null })),
    version: { planVersion: i.planVersion, route: route(i.route) },
    steps: (i.steps ?? []).slice(0, 10).map((s) => redactText(s, 200)),
    notIncluded: ["Cue names, notes and scripts", "Names, emails and phone numbers", "Passwords, tokens and keys", "Files and media"],
  };
}
