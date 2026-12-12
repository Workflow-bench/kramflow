// A MODEL of the programs / program_contacts tables used by route tests: an in-memory row with the version
// compare-and-set the routes rely on, the prepared migration's contact trigger (contact moves to a restricted table and is
// nulled on the row), optional absence of the migration's columns/tables, and a hook that lets "another writer" commit
// between a route's read and its write. It proves what the ROUTE does with those semantics. It is NOT Postgres and proves
// nothing about real locking, triggers or isolation.

export interface FakeState {
  row: Record<string, unknown>;
  /** program_contacts exists (migration applied) and holds the contact; the row column stays null. */
  restricted: boolean;
  contact: string | null;
  contactsReadError: { code: string; message?: string } | null;
  /** cancelled_at / cancel_reason exist (migration applied). */
  cancelColumns: boolean;
  writes: Record<string, unknown>[];
  /** Runs once, right before the next programs UPDATE is evaluated: another writer commits here. */
  beforeWrite: (() => void) | null;
}

export function makeFake(over: Partial<FakeState> = {}): FakeState {
  return { row: { id: "p1", event_id: "e1", name: "Keynote", version: 5, status: "confirmed", presenter_contact: null }, restricted: false, contact: null, contactsReadError: null, cancelColumns: false, writes: [], beforeWrite: null, ...over };
}

/** Another writer commits a contact change (as the app does: an update of programs, version + 1, trigger moves it). */
export function otherWriterSetsContact(f: FakeState, value: string | null) {
  f.row = { ...f.row, version: (f.row.version as number) + 1, ...(f.restricted ? {} : { presenter_contact: value }) };
  if (f.restricted) f.contact = value;
}

export function fakeClient(f: FakeState) {
  return {
    from: (table: string) => {
      let patch: Record<string, unknown> | null = null;
      const filters: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.update = (p: Record<string, unknown>) => ((patch = p), q);
      q.eq = (k: string, v: unknown) => ((filters[k] = v), q);
      q.maybeSingle = async () => {
        // The event row the required-fields policy reads (R1: an unread definition is no longer waved through): this model event is on the standard fields, an explicit null.
        if (table === "events") return { data: { form_config: null }, error: null };
        if (table === "program_contacts") {
          if (!f.restricted) return { data: null, error: { code: "42P01", message: 'relation "program_contacts" does not exist' } };
          if (f.contactsReadError) return { data: null, error: f.contactsReadError };
          return { data: f.contact === null ? null : { presenter_contact: f.contact }, error: null };
        }
        if (filters.id !== undefined && filters.id !== f.row.id) return { data: null, error: null };
        return { data: { ...f.row }, error: null };
      };
      q.then = (res: (v: unknown) => void) => {
        if (table !== "programs") return res({ data: [], error: null });
        if (!patch) return res({ data: [{ ...f.row }], error: null });
        const hook = f.beforeWrite;
        f.beforeWrite = null;
        hook?.();
        if (!f.cancelColumns && ("cancelled_at" in patch || "cancel_reason" in patch)) return res({ data: null, error: { code: "42703", message: "column does not exist" } });
        if (filters.id !== undefined && filters.id !== f.row.id) return res({ data: [], error: null });
        if (filters.version !== undefined && filters.version !== f.row.version) return res({ data: [], error: null });
        const next: Record<string, unknown> = { ...f.row, ...patch };
        if (f.restricted && "presenter_contact" in patch) {
          f.contact = (patch.presenter_contact as string | null) ?? null; // trigger: store (or clear) the restricted copy
          next.presenter_contact = null;
        }
        f.writes.push(patch);
        f.row = next;
        return res({ data: [{ ...f.row }], error: null });
      };
      return q;
    },
  };
}
