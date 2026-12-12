import { describe, expect, it } from "vitest";
import { fetchSessions } from "./sessions";

// The contact is removed on the server side of the query unless the audience may have it. In-memory client; the
// real tables and RLS are not involved (see the prepared migration for the persistence half).
type Row = Record<string, unknown>;
function client(opts: { contactsTable: Row[] | "missing"; programs: Row[] }) {
  const sessions = [{ id: "s1", sheet_name: "s1", event_name: "E", day_label: "D1", session_label: "AM", sort_order: 1, event_id: "e1" }];
  return {
    from(name: string) {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.order = () => q;
      q.then = (res: (v: unknown) => void) => {
        if (name === "sessions") return res({ data: sessions, error: null });
        if (name === "programs") return res({ data: opts.programs.map((p) => ({ ...p })), error: null });
        if (name === "partitions") return res({ data: [], error: null });
        if (name === "program_contacts") return res(opts.contactsTable === "missing" ? { data: null, error: { code: "42P01" } } : { data: opts.contactsTable, error: null });
        return res({ data: [], error: null });
      };
      return q;
    },
  } as never;
}
const prog = (id: string, contact: string | null): Row => ({ id, session_id: "s1", event_id: "e1", sort_order: 1, type: "item", name: id, presenter: "Ada", presenter_contact: contact, partition_id: null, status: "confirmed", duration: 5, time_is_computed: false });
const contacts = async (c: unknown, o?: { contacts?: "include" | "omit" }) => (await fetchSessions(c as never, "e1", o)).flatMap((s) => s.items.map((p) => p.presenterContact));

describe("fetchSessions contact delivery", () => {
  it("the default is OMIT: a caller that says nothing never receives a contact", async () => {
    const c = client({ contactsTable: "missing", programs: [prog("a", "+1 555 0100")] });
    expect(await contacts(c)).toEqual([null]);
    expect(await contacts(c, { contacts: "omit" })).toEqual([null]);
  });
  it("include reads the column today (before the migration: table missing)", async () => {
    expect(await contacts(client({ contactsTable: "missing", programs: [prog("a", "+1 555 0100"), prog("b", null)] }), { contacts: "include" })).toEqual(["+1 555 0100", null]);
  });
  it("after the migration the row column is null and include reads the restricted table; omit still gives null", async () => {
    const c = client({ contactsTable: [{ program_id: "a", presenter_contact: "+1 555 0100" }], programs: [prog("a", null), prog("b", null)] });
    expect(await contacts(c, { contacts: "include" })).toEqual(["+1 555 0100", null]);
    expect(await contacts(c, { contacts: "omit" })).toEqual([null, null]);
  });
  it("the table wins over a stale column value, and omit removes both", async () => {
    const c = client({ contactsTable: [{ program_id: "a", presenter_contact: "new" }], programs: [prog("a", "old")] });
    expect(await contacts(c, { contacts: "include" })).toEqual(["new"]);
    expect(await contacts(c)).toEqual([null]);
  });
});
