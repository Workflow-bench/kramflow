import { describe, expect, it } from "vitest";
import { IssueAttemptController } from "./issue-attempt";

// KF-117: a refused-until-approved issue is a DEFINITE refusal (nothing created), shows the review, and the approval is
// frozen into the NEW attempt that issues it. Scripted transport.
const review = { identical: false, critical: true, reasons: ["“Keynote” is on air."], affectedCues: [], roles: ["Presenters"], outputs: ["Green Room"], counts: {} };
const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const flush = async () => {
  for (let n = 0; n < 20; n++) await Promise.resolve();
};
function rig(answers: Response[]) {
  const wire: Record<string, unknown>[] = [];
  let ids = 0;
  const c = new IssueAttemptController({
    eventId: "e1",
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as never),
    fetch: (async (_u: string, init?: RequestInit) => {
      wire.push(JSON.parse(String(init!.body)));
      return answers.shift()!;
    }) as typeof fetch,
  });
  return { c, wire };
}

describe("critical amendment approval (client)", () => {
  it("an approval_required refusal shows the review, is idle (not unknown), and keeps the typed label and note", async () => {
    const { c } = rig([res(409, { ok: false, code: "approval_required", error: "Review it, then approve.", review })]);
    c.setLabel("Rev C");
    c.setNote("Swapped keynote");
    c.submit();
    await flush();
    expect(c.getState()).toMatchObject({ phase: "idle", attempt: null, label: "Rev C", note: "Swapped keynote", approval: { ownerRequired: false, review: { critical: true } } });
  });
  it("an owner_approval_required refusal (an editor) shows the review and says an owner must approve", async () => {
    const { c } = rig([res(403, { ok: false, code: "owner_approval_required", error: "Only the owner.", review })]);
    c.submit();
    await flush();
    expect(c.getState().approval).toMatchObject({ ownerRequired: true });
  });
  it("approving sends a NEW attempt with approveCritical and the note; the first attempt id is not reused", async () => {
    const { c, wire } = rig([res(409, { ok: false, code: "approval_required", error: "x", review }), res(201, { ok: true, issue: { id: "i", versionNumber: 4, label: null } })]);
    c.submit();
    await flush();
    c.approveAndIssue("Keynote swapped on purpose");
    await flush();
    expect(wire[0]).not.toHaveProperty("approveCritical");
    expect(wire[1]).toMatchObject({ approveCritical: true, approvalNote: "Keynote swapped on purpose" });
    expect(wire[1].attemptId).not.toBe(wire[0].attemptId);
    expect(c.getState()).toMatchObject({ phase: "idle", approval: null, message: { tone: "ok" } });
  });
  it("a lost answer to an APPROVED attempt stays unknown, and a retry sends the SAME approval and the SAME id", async () => {
    const wire: Record<string, unknown>[] = [];
    let n = 0;
    const c = new IssueAttemptController({
      eventId: "e1",
      newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as never),
      fetch: (async (_u: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          wire.push(JSON.parse(String(init.body)));
          if (wire.length === 1) throw new TypeError("lost");
          return res(200, { ok: true, replayed: true, issue: { id: "i", versionNumber: 4, label: null } });
        }
        return res(200, { ok: true, attempt: { status: "not-recorded" } });
      }) as typeof fetch,
    });
    c.approveAndIssue("why");
    await flush();
    expect(c.getState().phase).toBe("unknown");
    c.checkNow();
    await flush();
    c.retry();
    await flush();
    expect(wire).toHaveLength(2);
    expect(wire[1]).toEqual(wire[0]);
    expect(wire[1]).toMatchObject({ approveCritical: true, approvalNote: "why" });
  });
  it("dismissing clears the review; a normal submit never carries an approval", async () => {
    const { c, wire } = rig([res(409, { ok: false, code: "approval_required", error: "x", review }), res(201, { ok: true, issue: { id: "i", versionNumber: 1, label: null } })]);
    c.submit();
    await flush();
    c.dismissApproval();
    expect(c.getState().approval).toBeNull();
    c.submit();
    await flush();
    expect(wire[1]).not.toHaveProperty("approveCritical");
  });
});
