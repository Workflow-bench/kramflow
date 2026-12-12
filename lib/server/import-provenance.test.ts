import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
const fake = makeReadinessFake();
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Ivy Importer" }));
const { recordImportProvenance } = await import("./import-provenance");
import { PROVENANCE_LABEL } from "@/lib/domain/provenance";

describe("KF-269 import provenance", () => {
  it("records that content was IMPORTED, by the real importer, with real counts, and writes no actuals or acknowledgements", async () => {
    fake.reset();
    expect(await recordImportProvenance("e1", "u1", "spreadsheet upload", { sessions: 2, cues: 14, firstSessionId: "s1" })).toBe("recorded");
    const h = fake.rows("object_history")[0];
    expect(h).toMatchObject({ action: "import.applied", actor_name: "Ivy Importer", object_id: "s1" });
    expect(h.after).toMatchObject({ provenance: "imported", cuesWritten: 14, sessionsWritten: 2 });
    expect(String((h.after as { actuals: string }).actuals)).toContain("no actual");
    expect(fake.writes.filter((w) => !["object_history"].includes(w.table))).toEqual([]);
  });
  it("a missing or failing history table is reported as not recorded and never throws", async () => {
    fake.reset(); fake.missing.add("object_history");
    expect(await recordImportProvenance("e1", "u1", "reviewed import", { sessions: 1, cues: 1 })).toBe("not recorded");
    fake.missing.clear(); fake.failing.add("object_history");
    expect(await recordImportProvenance("e1", "u1", "reviewed import", { sessions: 1, cues: 1 })).toBe("not recorded");
  });
  it("imported and inferred are labelled differently from observed", () => {
    expect(PROVENANCE_LABEL.imported).toContain("nobody observed");
    expect(PROVENANCE_LABEL["observed-live"]).toContain("live controls");
  });
});
