import { describe, expect, it } from "vitest";
import type { Program, Session } from "@/lib/types";
import { compareIssue, createIssue, findIssueByAttempt, getIssue, isMissingTable, listIssues, planBasis } from "./plan-issues";

// Data-layer tests against an in-memory fake of the few PostgREST calls used.
// Evidence class: source/unit with a fake client. NOT proof against a real
// database: the prepared migration has not been applied anywhere.

type Row = Record<string, unknown>;

function fakeClient(opts: { missingTable?: boolean; conflictOnce?: boolean } = {}) {
  const rows: Row[] = [];
  let conflicts = opts.conflictOnce ? 1 : 0;
  const missing = { data: null, error: { code: "42P01", message: 'relation "plan_issues" does not exist' } };
  const from = (table: string) => {
    if (table !== "plan_issues") throw new Error("unexpected table " + table);
    const filters: Array<[string, unknown]> = [];
    let orderBy: { col: string; asc: boolean } | null = null;
    let limit: number | null = null;
    let mode: "select" | "insert" = "select";
    let inserted: Row | null = null;
    const run = () => {
      let out = rows.filter((r) => filters.every(([c, v]) => r[c] === v));
      if (orderBy) out = [...out].sort((a, b) => ((a[orderBy!.col] as number) - (b[orderBy!.col] as number)) * (orderBy!.asc ? 1 : -1));
      if (limit !== null) out = out.slice(0, limit);
      return out;
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => (filters.push([c, v]), q),
      order: (col: string, o: { ascending: boolean }) => ((orderBy = { col, asc: o.ascending }), q),
      limit: (n: number) => ((limit = n), q),
      insert: (row: Row) => ((mode = "insert"), (inserted = row), q),
      single: async () => {
        if (opts.missingTable) return missing;
        if (conflicts > 0) {
          conflicts--;
          // another writer took the number between our read and our insert
          rows.push({ ...inserted, id: "race-" + rows.length, issued_at: "2026-10-26T00:00:00Z" });
          return { data: null, error: { code: "23505", message: "duplicate key" } };
        }
        if (rows.some((r) => r.event_id === inserted!.event_id && r.version_number === inserted!.version_number)) return { data: null, error: { code: "23505", message: "dup" } };
        if (inserted!.attempt_id && rows.some((r) => r.event_id === inserted!.event_id && r.attempt_id === inserted!.attempt_id)) return { data: null, error: { code: "23505", message: "dup attempt" } };
        const row = { ...inserted, id: `issue-${rows.length + 1}`, issued_at: "2026-10-26T00:00:00Z" };
        rows.push(row);
        return { data: row, error: null };
      },
      maybeSingle: async () => (opts.missingTable ? missing : { data: run()[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(opts.missingTable ? missing : { data: run(), error: null }).then(resolve),
    };
    void mode;
    return q;
  };
  return { client: { from } as never, rows };
}

const prog = (id: string, order: number, over: Partial<Program> = {}): Program =>
  ({
    id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: "SECRET",
    sectionLabel: null, partitionId: "p1", scheduledStart: "9:00 AM", scheduledEnd: "9:10 AM", timeIsComputed: false, durationMinutes: 10,
    audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null },
    cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null,
    ...over,
  }) as Program;
const plan = (items: Program[]): Session[] => [
  { id: "s1", sheetName: "s1", eventName: "E", dayLabel: "Day 1", sessionLabel: "AM", items, partitions: [{ id: "p1", sessionId: "s1", label: "M", sortOrder: 1, startTime: "9:00 AM" }] },
];
const actor = { userId: "u1", name: "Pat" };

describe("issuing", () => {
  it("numbers versions per event, stores a contact-free snapshot and a hash", async () => {
    const { client, rows } = fakeClient();
    const one = await createIssue(client, { eventId: "e1", sessions: plan([prog("a", 1)]), actor, label: " Rev A ", note: "first" });
    expect(one).toMatchObject({ ok: true, value: { versionNumber: 1, label: "Rev A", note: "first", cueCount: 1, issuedByName: "Pat" } });
    expect(JSON.stringify(rows[0].snapshot)).not.toContain("SECRET");
    expect(rows[0].content_hash).toMatch(/^[0-9a-f]{64}$/);
    const two = await createIssue(client, { eventId: "e1", sessions: plan([prog("a", 1), prog("b", 2)]), actor });
    expect(two).toMatchObject({ ok: true, value: { versionNumber: 2 } });
    const other = await createIssue(client, { eventId: "e2", sessions: plan([prog("a", 1)]), actor });
    expect(other).toMatchObject({ ok: true, value: { versionNumber: 1 } });
  });
  it("refuses to issue an unchanged plan and says which version already matches", async () => {
    const { client } = fakeClient();
    await createIssue(client, { eventId: "e1", sessions: plan([prog("a", 1)]), actor });
    const again = await createIssue(client, { eventId: "e1", sessions: plan([prog("a", 1)]), actor });
    expect(again).toMatchObject({ ok: false, reason: "no-changes", latest: { versionNumber: 1 } });
  });
  it("refuses an empty plan", async () => {
    const { client } = fakeClient();
    expect(await createIssue(client, { eventId: "e1", sessions: plan([]), actor })).toMatchObject({ ok: false, reason: "error" });
  });
  it("retries when two people race for the same number", async () => {
    const { client, rows } = fakeClient({ conflictOnce: true });
    const r = await createIssue(client, { eventId: "e1", sessions: plan([prog("a", 1)]), actor });
    // The racer's row (version 1, same content) was inserted first; our retry sees it as identical.
    expect(rows).toHaveLength(1);
    expect(r).toMatchObject({ ok: false, reason: "no-changes" });
  });
  it("reports a database without the table as disabled, never a vague failure", async () => {
    const { client } = fakeClient({ missingTable: true });
    expect(await createIssue(client, { eventId: "e1", sessions: plan([prog("a", 1)]), actor })).toMatchObject({ ok: false, reason: "disabled" });
    expect(await listIssues(client, "e1")).toMatchObject({ ok: false, reason: "disabled" });
    expect(await getIssue(client, "e1", "x")).toMatchObject({ ok: false, reason: "disabled" });
    expect(isMissingTable({ code: "PGRST205", message: "Could not find the table 'public.plan_issues'" })).toBe(true);
    expect(isMissingTable({ code: "23505", message: "dup" })).toBe(false);
  });
});

describe("listing and comparing", () => {
  const setup = async () => {
    const f = fakeClient();
    await createIssue(f.client, { eventId: "e1", sessions: plan([prog("a", 1), prog("b", 2)]), actor });
    await createIssue(f.client, { eventId: "e1", sessions: plan([prog("a", 1, { durationMinutes: 15 }), prog("b", 2), prog("c", 3)]), actor });
    return f;
  };
  it("lists newest first without snapshots", async () => {
    const { client } = await setup();
    const r = await listIssues(client, "e1");
    expect(r.ok && r.value.map((i) => i.versionNumber)).toEqual([2, 1]);
    expect(JSON.stringify(r)).not.toContain("snapshot");
  });
  it("compares an issue with the previous one as an amendment (older -> newer)", async () => {
    const { client } = await setup();
    const r = await compareIssue(client, { eventId: "e1", issueId: "issue-2", against: "previous", currentSessions: [] });
    expect(r.ok).toBe(true);
    if (r.ok && "diff" in r.value) {
      expect(r.value.from).toMatchObject({ summary: { versionNumber: 1 } });
      expect(r.value.to).toMatchObject({ kind: "issue", summary: { versionNumber: 2 } });
      expect(r.value.diff.summary).toMatchObject({ added: 1, changed: 1 });
    }
  });
  it("the first version has nothing earlier to compare with", async () => {
    const { client } = await setup();
    const r = await compareIssue(client, { eventId: "e1", issueId: "issue-1", against: "previous", currentSessions: [] });
    expect(r).toMatchObject({ ok: true, value: { first: true, summary: { versionNumber: 1 } } });
  });
  it("compares with the current plan, including edits made after the issue", async () => {
    const { client } = await setup();
    const now = plan([prog("a", 1, { durationMinutes: 15 }), prog("b", 2, { title: "Renamed" }), prog("c", 3)]);
    const r = await compareIssue(client, { eventId: "e1", issueId: "issue-2", against: "current", currentSessions: now });
    expect(r.ok && "diff" in r.value && r.value.to).toEqual({ kind: "current" });
    expect(r.ok && "diff" in r.value && r.value.diff.cues.map((c) => [c.kind, c.cueId])).toEqual([["changed", "b"]]);
  });
  it("another event's issue is invisible, and an unknown id is not-found", async () => {
    const { client } = await setup();
    expect(await getIssue(client, "e2", "issue-1")).toMatchObject({ ok: false, reason: "not-found" });
    expect(await compareIssue(client, { eventId: "e1", issueId: "nope", against: "previous", currentSessions: [] })).toMatchObject({ ok: false, reason: "not-found" });
  });
});

describe("plan basis: draft or issued", () => {
  it("unavailable when the table is missing, none before any issue, matches/changed after", async () => {
    const sessions = plan([prog("a", 1)]);
    expect(await planBasis(fakeClient({ missingTable: true }).client, "e1", sessions)).toEqual({ status: "unavailable" });
    const f = fakeClient();
    expect((await planBasis(f.client, "e1", sessions)).status).toBe("none");
    await createIssue(f.client, { eventId: "e1", sessions, actor, label: null });
    const same = await planBasis(f.client, "e1", plan([prog("a", 1)]));
    expect(same).toMatchObject({ status: "matches", latest: { versionNumber: 1 } });
    const edited = await planBasis(f.client, "e1", plan([prog("a", 1, { durationMinutes: 11 })]));
    expect(edited).toMatchObject({ status: "changed", latest: { versionNumber: 1 } });
    // another event's issues never count
    expect((await planBasis(f.client, "e2", sessions)).status).toBe("none");
  });
});

describe("idempotent issuing by attempt id (fake client, not a real database)", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const p1 = plan([prog("a", 1)]);

  it("the same attempt returns the version it already created and writes nothing new", async () => {
    const f = fakeClient();
    const first = await createIssue(f.client, { eventId: "e1", sessions: p1, actor, label: "Rev A", attemptId: A });
    expect(first.ok && !first.replayed).toBe(true);
    // the plan changes before the retry: the retry still returns the original, never a second version
    const retry = await createIssue(f.client, { eventId: "e1", sessions: plan([prog("a", 1), prog("b", 2)]), actor, label: "Rev A", attemptId: A });
    expect(retry).toMatchObject({ ok: true, replayed: true, value: { versionNumber: 1 } });
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]).toMatchObject({ attempt_id: A, issued_by_user_id: "u1", issued_by_name: "Pat" });
  });
  it("a different attempt on an unchanged plan is still refused as no-changes", async () => {
    const f = fakeClient();
    await createIssue(f.client, { eventId: "e1", sessions: p1, actor, attemptId: A });
    expect(await createIssue(f.client, { eventId: "e1", sessions: p1, actor, attemptId: B })).toMatchObject({ ok: false, reason: "no-changes" });
  });
  it("a duplicate request that lands between the check and the insert is a replay, not a conflict", async () => {
    const f = fakeClient({ conflictOnce: true });
    // the racing writer used the same attempt id
    const realFrom = (f.client as unknown as { from: (t: string) => Record<string, unknown> }).from;
    const wrapped = {
      from: (t: string) => {
        const q = realFrom(t) as { single: () => Promise<unknown> };
        const single = q.single;
        q.single = async () => {
          const r = await single();
          const last = f.rows[f.rows.length - 1];
          if (last && String(last.id).startsWith("race-")) last.attempt_id = A;
          return r;
        };
        return q;
      },
    };
    const r = await createIssue(wrapped as never, { eventId: "e1", sessions: p1, actor, attemptId: A });
    expect(r).toMatchObject({ ok: true, replayed: true });
    expect(f.rows).toHaveLength(1);
  });
  it("rejects a malformed attempt id instead of ignoring it", async () => {
    const f = fakeClient();
    expect(await createIssue(f.client, { eventId: "e1", sessions: p1, actor, attemptId: "not-a-uuid" })).toMatchObject({ ok: false });
    expect(f.rows).toHaveLength(0);
  });
  it("reconciliation is read-only: found, not recorded, other event, and disabled", async () => {
    const f = fakeClient();
    expect(await findIssueByAttempt(f.client, "e1", A)).toEqual({ ok: true, value: null });
    await createIssue(f.client, { eventId: "e1", sessions: p1, actor, attemptId: A });
    const before = JSON.stringify(f.rows);
    expect(await findIssueByAttempt(f.client, "e1", A)).toMatchObject({ ok: true, value: { versionNumber: 1 } });
    expect(await findIssueByAttempt(f.client, "e2", A)).toEqual({ ok: true, value: null });
    expect(JSON.stringify(f.rows)).toBe(before);
    expect(await findIssueByAttempt(fakeClient({ missingTable: true }).client, "e1", A)).toMatchObject({ ok: false, reason: "disabled" });
  });
});
