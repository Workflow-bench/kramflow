import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedCueSheet } from "@/lib/parse-cuesheet";
import { CHECKED_FIELDS, compareSession, IMPORT_MAX_CHECKS, IMPORT_POST_TIMEOUT_MS, IMPORT_READ_TIMEOUT_MS, ImportAttemptController, refusalMessage, validateSuccess, type ImportInput, type ReadResult } from "./import-attempt";

// Codex F3. Deferred POST and read answers, fake timers, no network. The
// destination here is an EXISTING session replaced wholesale.
const prog = (n: number, name: string) => ({ sort_order: n, session_id: "venue-main", section_label: null, partition_id: null, type: "item" as const, name, description: null, presenter: null, presenter_requirement: null, presenter_contact: null, duration: 10, start_time: null, end_time: null, audio_mics: false, audio_track: false, video_sidescreen: "none" as const, backdrop: false, video_ppt_needed: false, hall_lights: null, stage_lights: null, camera_angle: null, props: null, curtains: null, remarks: null, status: "confirmed" as const, color_tag: null });
const sheet = (names = ["A", "B"]): ParsedCueSheet => ({ sessions: [{ id: "venue-main", sheet_name: "x", event_name: "E", day_label: "Day 1", session_label: "Morning", sort_order: 0 }], partitions: [], programs: names.map((n, i) => prog(i + 1, n)) });
const input = (over: Partial<ImportInput["destination"]> = {}, s = sheet()): ImportInput => ({ eventId: "e1", sheet: s, destination: { existingId: "venue-main", label: "Day 1 • Morning", preIds: ["old1", "old2", "old3"], ...over } });
const okBody = (s = sheet()) => JSON.stringify({ ok: true, sessionsWritten: 1, programsWritten: s.programs.length, sessionIds: { "venue-main": "venue-main" } });

type Post = { body: string; resolve: (r: { status: number; text: string }) => void; reject: (e: unknown) => void; signal: AbortSignal };
type Read = { id: string; resolve: (r: ReadResult) => void; reject: (e: unknown) => void };
let posts: Post[]; let reads: Read[]; let done: unknown[]; let late: number; let left: string[];

function make() {
  const c = new ImportAttemptController({
    post: (body, signal) => new Promise((resolve, reject) => { posts.push({ body, resolve, reject, signal }); signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); }),
    readSession: (id) => new Promise((resolve, reject) => { reads.push({ id, resolve, reject }); }),
    setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as never),
    onDone: (d) => done.push(d), onLateSuccess: () => { late++; }, onLeftUnresolved: (t) => left.push(t),
  });
  return c;
}
const flush = () => vi.advanceTimersByTimeAsync(0);
const rows = (ids: string[], names: string[] = []) => ({ ok: true as const, rows: ids.map((id, i) => ({ id, sort_order: i + 1, name: names[i] ?? `n${i}`, type: "item", start_time: null, end_time: null, duration: 10, status: "confirmed", presenter: null, remarks: null })) });
beforeEach(() => { vi.useFakeTimers(); posts = []; reads = []; done = []; late = 0; left = []; });
afterEach(() => vi.useRealTimers());

describe("strict success shape", () => {
  const s = sheet();
  it("only the exact success a replace returns is success", () => {
    expect(validateSuccess(200, okBody(), s)).toEqual({ ok: true, sessionIds: { "venue-main": "venue-main" } });
    for (const [status, text] of [
      [200, ""], [200, "{}"], [200, "not json"], [200, "null"], [200, JSON.stringify({ ok: true })],
      [200, JSON.stringify({ ok: true, sessionsWritten: 1, programsWritten: 2 })], // no sessionIds
      [200, JSON.stringify({ ok: true, sessionsWritten: 1, programsWritten: 99, sessionIds: { "venue-main": "x" } })], // wrong count
      [200, JSON.stringify({ ok: true, sessionsWritten: 1, programsWritten: 2, sessionIds: { other: "x" } })], // not our session
      [200, JSON.stringify({ ok: true, sessionsWritten: 1, programsWritten: 2, sessionIds: { "venue-main": "" } })],
      [200, JSON.stringify({ ok: false, error: "x" })], [201, okBody()], [204, ""],
    ] as const) expect(validateSuccess(status, text, s).ok, `${status} ${text}`).toBe(false);
  });
  it("a refusal needs a definite status and the app's own error text", () => {
    expect(refusalMessage(403, JSON.stringify({ ok: false, error: "No." }))).toBe("No.");
    expect(refusalMessage(400, "<html>")).toBeNull();
    expect(refusalMessage(500, JSON.stringify({ error: "x" }))).toBeNull();
    expect(refusalMessage(429, JSON.stringify({ error: "x" }))).toBeNull();
  });
});

describe("attempt lifecycle", () => {
  it("success: validated, onDone once, idle", async () => {
    const c = make(); c.begin(input());
    expect(c.getState().phase).toBe("sending");
    posts[0].resolve({ status: 200, text: okBody() }); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", attempt: null });
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ sessionIds: { "venue-main": "venue-main" } });
  });
  it("a definite refusal leaves nothing applied and is not 'unknown'", async () => {
    const c = make(); c.begin(input());
    posts[0].resolve({ status: 403, text: JSON.stringify({ ok: false, error: "Not allowed to import into this event." }) }); await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", attempt: null, message: { tone: "error" } });
    expect(c.getState().message!.text).toContain("Nothing was imported");
    expect(reads).toHaveLength(0);
    expect(done).toEqual([]);
  });
  it.each([
    ["a corrupt 200 body", () => ({ status: 200, text: "<!doctype html>" })],
    ["a 200 with {}", () => ({ status: 200, text: "{}" })],
    ["a 200 that reports a different count", () => ({ status: 200, text: JSON.stringify({ ok: true, sessionsWritten: 1, programsWritten: 7, sessionIds: { "venue-main": "venue-main" } }) })],
    ["a 502", () => ({ status: 502, text: "" })],
  ])("%s is UNKNOWN, never success, and onDone is not called", async (_n, answer) => {
    const c = make(); c.begin(input());
    posts[0].resolve(answer()); await flush();
    expect(c.getState().phase).toBe("reconciling");
    expect(done).toEqual([]);
    expect(c.getState().message!.text).toContain("don't know whether");
  });
  // R4: unknown means unresolved. There is no method on the controller that can send a second request.
  const NO_CLAIMS = /unchanged|not applied|was applied|provabl|very likely|has been imported|completed/i;
  const noWritePath = (c: ReturnType<typeof make>) => {
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(c)).concat(Object.keys(c));
    expect(methods.filter((m) => /retry|resend|again|accept|confirm|replay/i.test(m) && m !== "reconcile")).toEqual([]);
  };

  it("the controller has no retry, resend or accept-as-done method at all", () => {
    noWritePath(make());
  });

  it("lost after acceptance: looks read-only, reports an observation (not a conclusion), never resends and never calls onDone", async () => {
    const c = make(); c.begin(input());
    posts[0].reject(new TypeError("lost")); await flush();
    expect(reads).toHaveLength(1); expect(reads[0].id).toBe("venue-main");
    reads[0].resolve(rows(["n1", "n2"], ["A", "B"])); await flush();
    const o = c.getState().attempt!.observation!;
    expect(o).toMatchObject({ kind: "read", sameIds: false, anyOldIdPresent: false, checkedFieldsMatchPayload: true });
    expect(o.text).toMatch(/cannot show that the import did or did not apply/);
    expect(o.text).toMatch(/Not compared: .*props.*microphones/);
    expect(o.text).not.toMatch(NO_CLAIMS);
    expect(c.getState().phase).toBe("unknown");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(posts).toHaveLength(1);
    expect(done).toEqual([]);
  });

  it("same cue ids are NOT 'unchanged': the observation says so, and no second POST can be produced even if a caller tries every route and 'confirms' twice", async () => {
    const c = make(); const edited = input(); c.begin(edited);
    posts[0].reject(new TypeError("lost")); await flush();
    reads[0].resolve(rows(["old1", "old2", "old3"], ["Renamed by another operator", "x", "y"])); await flush();
    const o = c.getState().attempt!.observation!;
    expect(o).toMatchObject({ kind: "read", sameIds: true });
    expect(o.text).toMatch(/does not mean nothing happened/);
    expect(o.text).toMatch(/edited without changing their ids/);
    expect(o.text).not.toMatch(NO_CLAIMS);
    // every conceivable recovery call, twice (a user confirming twice): none exists, none sends
    const any = c as unknown as Record<string, unknown>;
    for (const name of ["retry", "resend", "retryUnchanged", "acceptAsDone", "confirmRetry", "sendAgain"]) {
      expect(any[name], name).toBeUndefined();
    }
    await flush();
    expect(posts).toHaveLength(1);
    expect(done).toEqual([]);
    edited.sheet.programs[0].name = "tampered"; await flush();
    expect(posts).toHaveLength(1);
  });

  it("the independent probe's scenario: same ids with edited name, duration and notes is not reported as unchanged and cannot trigger a second POST", async () => {
    const before = { id: "old-1", sort_order: 1, name: "Original", type: "item", start_time: null, end_time: null, duration: 30, status: "confirmed", presenter: null, remarks: "Before" };
    const concurrentEdit = { ...before, name: "Changed by another operator", duration: 90, remarks: "Important new notes" };
    const payload = { ...before, session_id: "venue-main", name: "Imported", remarks: "From CSV" } as never;
    const o = compareSession([before.id], [payload], [concurrentEdit]);
    expect(o.kind === "read" && o.sameIds).toBe(true);
    expect(o.text).not.toMatch(NO_CLAIMS);
    const c = make(); c.begin(input({ preIds: [before.id] }));
    posts[0].reject(new TypeError("response lost")); await flush();
    reads[0].resolve({ ok: true, rows: [concurrentEdit] }); await flush();
    expect(posts).toHaveLength(1);
  });

  it("some old ids present and some not: reported as a change of unknown cause, with no write path", async () => {
    const c = make(); c.begin(input());
    posts[0].reject(new TypeError("lost")); await flush();
    reads[0].resolve(rows(["old1", "someone-new"])); await flush();
    const o = c.getState().attempt!.observation!;
    expect(o).toMatchObject({ kind: "read", sameIds: false, anyOldIdPresent: true });
    expect(o.text).toMatch(/has changed since before this attempt, by this import or by something else/);
    expect(posts).toHaveLength(1); expect(done).toEqual([]);
  });

  it("an unreadable session (rejected, hung or failed read) says nothing about it; checks are bounded and read-only", async () => {
    const c = make(); c.begin(input());
    posts[0].reject(new TypeError("lost")); await flush();
    reads[0].reject(new Error("offline")); await flush();
    expect(c.getState().attempt!.observation).toMatchObject({ kind: "unreadable" });
    void c.reconcile(); await flush();
    await vi.advanceTimersByTimeAsync(IMPORT_READ_TIMEOUT_MS + 1);
    expect(c.getState().attempt!.observation).toMatchObject({ kind: "unreadable" });
    for (let i = 0; i < IMPORT_MAX_CHECKS + 3; i++) { void c.reconcile(); await flush(); reads.at(-1)?.resolve({ ok: false }); await flush(); }
    expect(reads.length).toBeLessThanOrEqual(IMPORT_MAX_CHECKS);
    expect(posts).toHaveLength(1);
  });

  it("a hung request (headers or body) is aborted at its deadline and becomes unknown", async () => {
    const c = make(); c.begin(input());
    await vi.advanceTimersByTimeAsync(IMPORT_POST_TIMEOUT_MS + 1);
    expect(posts[0].signal.aborted).toBe(true);
    expect(c.getState().attempt!.reason).toBe("timeout");
    expect(c.getState().phase).toBe("reconciling");
  });
  it("a NEW session has no id to look at: nothing to read, and the limitation is stated", async () => {
    const c = make(); c.begin(input({ existingId: null, preIds: null, label: "Day 2 • Evening (new)" }));
    posts[0].reject(new TypeError("lost")); await flush();
    expect(c.getState()).toMatchObject({ phase: "unknown", attempt: { observation: { kind: "unavailable" } } });
    expect(c.getState().attempt!.observation!.text).toMatch(/server chooses its id/);
    expect(reads).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_000); expect(posts).toHaveLength(1);
  });
  it("abandon never resends; a late success afterwards is only a notice and does not close or clear anything", async () => {
    const c = make(); c.begin(input());
    c.abandon();
    expect(c.getState().phase).toBe("idle");
    posts[0].resolve({ status: 200, text: okBody() }); await flush();
    expect(done).toEqual([]);
    expect(late).toBe(1);
    expect(c.getState().notice!.text).toContain("earlier import attempt");
    expect(c.getState().phase).toBe("idle");
  });
  it("a late answer for an old attempt cannot disturb a newer one", async () => {
    const c = make(); c.begin(input());
    posts[0].reject(new TypeError("lost")); await flush();
    c.abandon();
    c.begin(input({}, sheet(["X"]))); // attempt B
    expect(c.getState().phase).toBe("sending");
    reads[0].resolve(rows(["old1", "old2", "old3"])); await flush(); // A's read answers late
    expect(c.getState()).toMatchObject({ phase: "sending", attempt: { rowCount: 1 } });
    posts[1].resolve({ status: 200, text: okBody(sheet(["X"])) }); await flush();
    expect(done).toHaveLength(1);
    expect((done[0] as { programs: unknown[] }).programs).toHaveLength(1);
  });
  it("disposing (panel closed) with an unresolved attempt reports it and ignores the late answer", async () => {
    const c = make(); c.begin(input());
    c.dispose();
    expect(left[0]).toContain("still unresolved");
    expect(left[0]).toContain("not resent");
    posts[0].resolve({ status: 200, text: okBody() }); await flush();
    expect(done).toEqual([]);
  });
  it("a second begin is ignored while an attempt is open", async () => {
    const c = make(); c.begin(input()); c.begin(input({}, sheet(["Z"])));
    expect(posts).toHaveLength(1);
  });
});

describe("observing the session against the frozen attempt (observations, not verdicts)", () => {
  const payload = sheet(["A", "B"]).programs;
  it("the same ids: said as an observation with the limits of the comparison", () => {
    const o = compareSession(["a", "b"], payload, rows(["b", "a"]).rows);
    expect(o).toMatchObject({ kind: "read", sameIds: true, checkedFieldsMatchPayload: null });
    expect(o.text).toMatch(/cue content was not compared/);
  });
  it("no old ids: reports whether the COMPARED fields match, and always lists what was not compared", () => {
    const yes = compareSession(["a", "b"], payload, rows(["x", "y"], ["A", "B"]).rows);
    expect(yes).toMatchObject({ kind: "read", checkedFieldsMatchPayload: true });
    const swapped = compareSession(["a", "b"], payload, rows(["x", "y"], ["B", "A"]).rows);
    expect(swapped).toMatchObject({ checkedFieldsMatchPayload: false });
    expect(compareSession(["a", "b"], payload, rows(["x"], ["A"]).rows)).toMatchObject({ checkedFieldsMatchPayload: false });
    for (const o of [yes, swapped]) expect(o.text).toMatch(/Not compared: description, section, props, microphones/);
  });
  it("props, microphone and section differences are invisible to the comparison, so a match is never confirmation", () => {
    // the independent probe's second case: operational content differs, new ids, compared fields equal
    const payloadWithProps = [{ ...payload[0], props: "Imported prop", audio_mics: false }, payload[1]];
    const readBack = rows(["x", "y"], ["A", "B"]).rows.map((r, i) => ({ ...r, props: i === 0 ? "Wrong prop" : null, audio_mics: true }));
    const o = compareSession(["a", "b"], payloadWithProps as never, readBack);
    expect(o).toMatchObject({ kind: "read", checkedFieldsMatchPayload: true }); // equal on what is compared...
    expect(o.text).toMatch(/props/);                                        // ...and the text says props and microphones were NOT looked at
    expect(o.text).toMatch(/cannot show that the import did or did not apply/);
    expect(o.text).not.toMatch(/unchanged|not applied|very likely|provabl/i);
    expect(CHECKED_FIELDS).not.toContain("props");
    expect(CHECKED_FIELDS).not.toContain("audio_mics");
  });
});

describe("shared by the AI and Excel imports: frozen raw body, several destinations", () => {
  const multi = (): ParsedCueSheet => ({
    sessions: [
      { id: "day-1-evening", sheet_name: "x", event_name: "E", day_label: "Day 1", session_label: "Closing", sort_order: 0 },
      { id: "day-3-open", sheet_name: "x", event_name: "E", day_label: "Day 3", session_label: "Open", sort_order: 1 },
    ],
    partitions: [],
    programs: [{ ...prog(1, "A"), session_id: "day-1-evening" }, { ...prog(1, "B"), session_id: "day-3-open" }, { ...prog(2, "C"), session_id: "day-3-open" }],
  });
  const multiInput = (s = multi()): ImportInput => ({
    eventId: "e1", sheet: s,
    destination: { existingId: null, label: "2 sessions", preIds: null, inspect: [{ id: "day-1-evening", label: "Day 1 • Closing" }], unavailableText: "This import writes 2 sessions. Nothing is sent again." },
  });

  it("passes the frozen raw body to post unchanged, and a later edit of the caller's sheet cannot reach it", async () => {
    const seen: unknown[] = [];
    const c = new ImportAttemptController({
      post: (body, signal, raw) => { seen.push({ body, raw }); return new Promise(() => { void signal; }); },
      readSession: async () => ({ ok: false }), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as never),
      onDone: () => {}, onLateSuccess: () => {}, onLeftUnresolved: () => {},
    });
    const s = multi();
    const raw = { frozen: "form" };
    c.begin({ ...multiInput(s), raw });
    s.programs[0].name = "EDITED AFTER";
    s.sessions.push(s.sessions[0]);
    expect((seen[0] as { raw: unknown }).raw).toBe(raw);
    const sent = JSON.parse((seen[0] as { body: string }).body);
    expect(sent.sheet.programs[0].name).toBe("A");
    expect(sent.sheet.sessions).toHaveLength(2);
  });

  it("several sessions: success needs every session in the map and both counts; a partial map is unknown", async () => {
    const full = { ok: true, sessionsWritten: 2, programsWritten: 3, sessionIds: { "day-1-evening": "day-1-evening", "day-3-open": "day-3-open" } };
    expect(validateSuccess(200, JSON.stringify(full), multi()).ok).toBe(true);
    expect(validateSuccess(200, JSON.stringify({ ...full, sessionIds: { "day-1-evening": "day-1-evening" } }), multi()).ok).toBe(false);
    expect(validateSuccess(200, JSON.stringify({ ...full, sessionsWritten: 1 }), multi()).ok).toBe(false);
    const c = make(); c.begin(multiInput());
    posts[0].resolve({ status: 200, text: JSON.stringify({ ...full, programsWritten: 2 }) }); await flush();
    expect(c.getState().phase).toBe("unknown");
    expect(done).toEqual([]);
  });

  it("an unresolved multi-session attempt never reads, states why, and lists the sessions to inspect; counts are kept", async () => {
    const c = make(); c.begin(multiInput());
    expect(c.getState().attempt).toMatchObject({ rowCount: 3, sessionCount: 2, inspect: [{ id: "day-1-evening", label: "Day 1 • Closing" }] });
    posts[0].reject(new TypeError("offline")); await flush();
    expect(c.getState().phase).toBe("unknown");
    expect(c.getState().attempt!.observation).toMatchObject({ kind: "unavailable", text: expect.stringContaining("writes 2 sessions") });
    expect(reads).toHaveLength(0);
    await c.reconcile();
    expect(reads).toHaveLength(0);
    expect(posts).toHaveLength(1);
  });
});
