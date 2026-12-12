// A LONG synthetic plan for the REAL print page (KF-091): two shows, 120 and 90 cues, sections, long titles, long unbroken URLs, a presenter contact that must never print.
// Only data and the network are fixtures; the print page, its CSS and Chromium's pagination are real.
const w = window as unknown as Record<string, unknown>;
export const cfg = (w.__cfg ?? {}) as { rows?: number };
export const CONTACT = "+1 555 0142 SECRET-CONTACT";
export const LONG_URL = "https://example.test/" + "very-long-unbroken-path-segment-".repeat(5) + "end-marker";
const item = (show: string, n: number, title: string, partitionId: string | null) => ({ id: `${show}-c${n}`, order: n, type: n % 37 === 0 ? "break" : "item", title, kicker: null, itemCode: null, presenter: n % 5 === 0 ? `Presenter ${n} with a rather long name and affiliation text ${"X".repeat(n % 3 === 0 ? 60 : 0)}` : null, presenterRequirement: null, presenterContact: CONTACT, sectionLabel: null, partitionId, scheduledStart: `${String(8 + Math.floor(n / 6)).padStart(2, "0")}:${String((n % 6) * 10).padStart(2, "0")}`, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5 + (n % 4) * 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null });
const mk = (show: string, label: string, count: number) => {
  const parts = Array.from({ length: Math.ceil(count / 12) }, (_, i) => ({ id: `${show}-p${i}`, sessionId: show, label: `Section ${i + 1} ${i % 4 === 0 ? "L".repeat(70) : "Opening block"}`, sortOrder: i, startTime: null }));
  return { id: show, sheetName: show, eventName: "KF-091 Test Event", dayLabel: label, sessionLabel: label.includes("1") ? "Morning" : "Evening", partitions: parts, items: Array.from({ length: count }, (_, k) => { const n = k + 1; return item(show, n, `${show.toUpperCase()} Cue ${String(n).padStart(3, "0")} ${n % 9 === 0 ? "Long title that wraps across several lines in the narrow item column of the printed table " : ""}${n % 15 === 0 ? LONG_URL : ""} END${n}`, parts[Math.floor(k / 12)].id); }) };
};
export const sessions = [mk("s1", "Day 1", cfg.rows ?? 120), mk("s2", "Day 2", Math.round((cfg.rows ?? 120) * 0.75))] as never[];
const J = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
window.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("/freshness-qr")) return J({ ok: true, state: "ready", issue: 7, latest: 7, url: "https://kramflow.test/api/freshness/fixture-token.sig", generatedAt: new Date().toISOString() });
  return J({ event: { name: "KF-091 Test Event" } });
}) as typeof fetch;
