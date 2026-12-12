import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

const fake = makeReadinessFake();
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u", eventId, role: "editor" }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async () => {} }));
vi.mock("@/lib/data/sessions", () => ({ applyContactDelivery: async () => {} }));
const { POST } = await import("./route");
const call = async (b: unknown) => {
  const r = await POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), { params: Promise.resolve({ eventId: "e1" }) });
  return { status: r.status, ...(await r.json()) } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const A = "00000000-0000-4000-8000-000000000001", B = "00000000-0000-4000-8000-000000000002", Z = "00000000-0000-4000-8000-000000000009", P1 = "00000000-0000-4000-8000-000000000007";
let seq = 0;
let failAt = 0;
const prog = (id: string, session_id: string, o: Record<string, unknown> = {}) => ({ id, event_id: "e1", session_id, partition_id: null, sort_order: 1, name: id, type: "item", duration: 10, status: "confirmed", start_time: null, time_is_computed: true, ...o });
beforeEach(() => {
  fake.reset();
  seq = 0;
  failAt = 0;
  fake.seed("sessions", [{ id: "s1", event_id: "e1", day_label: "Day 1", session_label: "AM" }, { id: "s2", event_id: "e1", day_label: "Day 2", session_label: "PM" }, { id: "sx", event_id: "other", day_label: "X", session_label: "Y" }]);
  fake.seed("partitions", [{ id: P1, event_id: "e1", session_id: "s1", label: "Opening", sort_order: 1, start_time: null }]);
  fake.seed("programs", [prog("00000000-0000-4000-8000-000000000001", "s1", { sort_order: 1, partition_id: P1 }), prog("00000000-0000-4000-8000-000000000002", "s1", { sort_order: 2, partition_id: P1, start_time: "9:00 AM", time_is_computed: false }), prog("00000000-0000-4000-8000-000000000009", "other", { event_id: "other" })]);
  fake.seed("record_lineage", []);
  fake.rpcHandlers.insert_program_into_partition = (a) => {
    seq++;
    if (failAt && seq === failAt) return { data: null, error: { message: "boom" } };
    const row = prog(`00000000-0000-4000-8000-1${String(seq).padStart(11, "0")}`, a.p_session_id as string, { name: a.p_name, partition_id: a.p_partition_id, status: a.p_status, sort_order: 100 + seq });
    fake.seed("programs", [row]);
    return { data: [row], error: null };
  };
});
describe("copy cues (KF-060/061)", () => {
  it("previews without writing, stating the timing effect", async () => {
    const r = await call({ sourceIds: [A, B], targetSessionId: "s2" });
    expect(r.preview).toBe(true);
    expect(r.effect.sentence).toContain("2 cues will be copied to the end of Day 2 PM");
    expect(r.effect.sentence).toContain("adds 20 min");
    expect(r.effect.sentence).toContain("1 has a fixed start time");
    expect(fake.rows("programs")).toHaveLength(3);
  });
  it("copies with new identities, drafts and lineage, into another show of this event", async () => {
    const r = await call({ sourceIds: [A, B], targetSessionId: "s2", confirm: true });
    expect(r.status).toBe(201);
    expect(r.created).toHaveLength(2);
    expect(fake.rows("programs").filter((p) => p.session_id === "s2").map((p) => p.status)).toEqual(["draft", "draft"]);
    expect(fake.rows("record_lineage").map((l) => l.source_id).sort()).toEqual([A, B]);
    expect(r.created).not.toContain(A);
  });
  it("copies a whole section into a NEW section, keeping the order and lineage", async () => {
    const r = await call({ sourceSectionId: P1, targetSessionId: "s2", confirm: true });
    expect(r.status).toBe(201);
    const sec = fake.rows("partitions").find((p) => p.id === r.sectionId);
    expect(sec).toMatchObject({ session_id: "s2", label: "Opening (copy)" });
    expect(fake.rows("programs").filter((p) => p.partition_id === r.sectionId)).toHaveLength(2);
    expect(fake.rows("record_lineage").some((l) => l.kind === "section" && l.source_id === P1)).toBe(true);
  });
  it("removes the copies already made if a later one fails, and says nothing was copied", async () => {
    failAt = 2;
    const r = await call({ sourceIds: [A, B], targetSessionId: "s2", confirm: true });
    expect(r.status).toBe(500);
    expect(r.error).toContain("nothing was copied");
    expect(fake.rows("programs").filter((p) => p.session_id === "s2")).toHaveLength(0);
  });
  it("refuses another event's show, another event's cue, an oversized request, and a missing lineage table", async () => {
    expect((await call({ sourceIds: [A], targetSessionId: "sx", confirm: true })).status).toBe(404);
    expect((await call({ sourceIds: [Z], targetSessionId: "s2", confirm: true })).status).toBe(404);
    expect((await call({ sourceIds: Array.from({ length: 51 }, (_, i) => `c${i}`), targetSessionId: "s2" })).status).toBe(400);
    fake.missing.add("record_lineage");
    expect((await call({ sourceIds: [A], targetSessionId: "s2", confirm: true })).status).toBe(501);
  });
});
