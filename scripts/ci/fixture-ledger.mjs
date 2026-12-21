// A per-test ledger of the fixtures a test created. cleanup() removes exactly what was recorded, by exact id, and nothing else.
// It runs from afterEach, which Playwright runs after a failed test too. One failed removal never stops the others, and the failures are reported together.
import { deleteAccount, deleteFixtureEvent } from "./admin.mjs";

export function createFixtureLedger(env, ownerId, fetchImpl = fetch) {
  const events = new Set();
  const accounts = new Set();
  return {
    /** Record an event the moment it exists, before anything else in the test can fail. */
    recordEvent(id, owner = ownerId) {
      events.add(JSON.stringify([String(id), String(owner)]));
      return id;
    },
    /** A test that deleted a recorded event itself (and proved it gone) takes it off the ledger, so cleanup does not look for it. */
    forgetEvent(id) {
      for (const k of [...events]) if (JSON.parse(k)[0] === String(id)) events.delete(k);
    },
    recordAccount(id) {
      accounts.add(String(id));
      return id;
    },
    pending() {
      return { events: events.size, accounts: accounts.size };
    },
    /** Removes only recorded fixtures. Returns what was removed; throws one error naming every removal that failed. Calling it again is a no-op. */
    async cleanup() {
      const removed = { events: [], accounts: [] };
      const failed = [];
      for (const key of [...events]) {
        const [id, owner] = JSON.parse(key);
        events.delete(key);
        try {
          if ((await deleteFixtureEvent(env, id, owner, fetchImpl)) === 1) removed.events.push(id);
          else failed.push(`event ${id}: not found for its owner`);
        } catch (e) {
          failed.push(`event ${id}: ${e instanceof Error ? e.message : "failed"}`);
        }
      }
      for (const id of [...accounts]) {
        accounts.delete(id);
        try {
          if (await deleteAccount(env, id, fetchImpl)) removed.accounts.push(id);
          else failed.push(`account ${id}: not removed`);
        } catch (e) {
          failed.push(`account ${id}: ${e instanceof Error ? e.message : "failed"}`);
        }
      }
      if (failed.length) throw new Error(`fixture cleanup left work behind: ${failed.join("; ")}`);
      return removed;
    },
  };
}
