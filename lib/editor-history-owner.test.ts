import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EDITOR_STATE_KEY, EditorHistoryOwner, type WindowLike } from "./editor-history-owner";

// A model of the browser's session history in which history.back()/forward()
// are asynchronous in full: the active entry doesn't change when back() is
// called, only when the queued traversal runs (flush / the next macrotask),
// and popstate fires at that moment. pushState is synchronous and truncates
// forward entries, as browsers do. Next.js merges its own fields into
// state; `next` stands in for them.
const RUN = "/e/ev/operator";
const PLAN = "/e/ev/operator/cue-sheet?session=s1#h";

function historyModel() {
  const entries: { state: unknown; url: string }[] = [
    { state: { next: "run" }, url: RUN },
    { state: { next: "plan" }, url: PLAN },
  ];
  let index = 1;
  const listeners = new Set<(e: { stopImmediatePropagation(): void }) => void>();
  /** URLs a router listening after the owners would have acted on. */
  const routed: string[] = [];
  const queue: (() => void)[] = [];
  const traverse = (delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= entries.length) return;
    index = target;
    let stopped = false;
    const event = { stopImmediatePropagation: () => { stopped = true; } };
    for (const l of [...listeners]) { l(event); if (stopped) return; }
    routed.push(entries[index].url);
  };
  const win: WindowLike = {
    history: {
      get state() {
        return entries[index].state;
      },
      pushState(data, _unused, url) {
        entries.splice(index + 1);
        entries.push({ state: { ...(data as object), next: "merged" }, url: String(url ?? entries[index].url) });
        index = entries.length - 1;
      },
      back() {
        queue.push(() => traverse(-1));
      },
      forward() {
        queue.push(() => traverse(1));
      },
    },
    get location() {
      return { href: entries[index].url };
    },
    addEventListener: (_t, l) => listeners.add(l),
    removeEventListener: (_t, l) => listeners.delete(l),
  };
  const h = {
    win,
    entries,
    url: () => entries[index].url,
    index: () => index,
    marker: () => (entries[index].state as Record<string, { key: string; token: string } | undefined>)[EDITOR_STATE_KEY] ?? null,
    /** A user pressing the browser's Back/Forward button. */
    userBack: () => queue.push(() => traverse(-1)),
    userForward: () => queue.push(() => traverse(1)),
    /** One traversal of several entries: an older entry picked from the Back menu, or two quick presses. */
    userJump: (delta: number) => queue.push(() => traverse(delta)),
    routed,
    /** Run every queued traversal, including ones queued while running. */
    flush: () => {
      while (queue.length) queue.shift()!();
    },
    /** Simulate a document reload on the current entry: listeners are gone, and the new document has a new window object. */
    reload: () => {
      listeners.clear();
      h.win = Object.create(win) as WindowLike;
    },
  };
  return h;
}

function owner(h: ReturnType<typeof historyModel>, isProtected = () => false) {
  const calls: string[] = [];
  const o = new EditorHistoryOwner(h.win, {
    isProtected,
    onBackClose: () => calls.push("close"),
    onBackProtected: () => calls.push("protect"),
  });
  return { o, calls };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Let the owner's deferred load check run, then deliver traversals. */
async function settle(h: ReturnType<typeof historyModel>) {
  for (let i = 0; i < 4; i++) {
    await vi.advanceTimersByTimeAsync(0);
    h.flush();
  }
}

describe("EditorHistoryOwner — basics (deferred traversal model)", () => {
  it("open pushes one owned entry at the same URL, keeping query and hash", async () => {
    const h = historyModel();
    const { o } = owner(h);
    await settle(h);
    o.open("create");
    expect(h.entries).toHaveLength(3);
    expect(h.url()).toBe(PLAN);
    expect(h.marker()).toMatchObject({ key: "create" });
    o.open("create"); // React dev double effect
    expect(h.entries).toHaveLength(3);
  });

  it("a remount adopts the current editor's entry instead of pushing", async () => {
    const h = historyModel();
    const a = owner(h);
    await settle(h);
    a.o.open("edit:1");
    a.o.dispose();
    const b = owner(h);
    b.o.open("edit:1");
    await settle(h); // the remount's deferred load check must not step back over an adopted entry
    expect(h.entries).toHaveLength(3);
    expect(b.o.isOwning).toBe(true);
    expect(h.marker()).toMatchObject({ key: "edit:1" });
  });

  it("clean Back closes the editor and stays on Plan; the next Back reaches Run", async () => {
    const h = historyModel();
    const { o, calls } = owner(h);
    await settle(h);
    o.open("create");
    h.userBack();
    h.flush();
    expect(calls).toEqual(["close"]);
    expect(h.url()).toBe(PLAN);
    o.close(); // the page's close effect: nothing left to consume
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN);
  });

  it("protected Back restores the entry once per Back and asks for one decision", async () => {
    const h = historyModel();
    const { o, calls } = owner(h, () => true);
    await settle(h);
    o.open("create");
    h.userBack();
    h.flush();
    h.userBack();
    h.flush();
    h.userBack();
    h.flush();
    expect(calls).toEqual(["protect", "protect", "protect"]);
    expect(h.entries).toHaveLength(3);
    expect(h.url()).toBe(PLAN);
    expect(h.marker()).toMatchObject({ key: "create" });
  });

  it("Discard after a protected Back steps over the entry; the next Back reaches Run", async () => {
    const h = historyModel();
    let dirty = true;
    const { o, calls } = owner(h, () => dirty);
    await settle(h);
    o.open("create");
    h.userBack();
    h.flush();
    dirty = false;
    o.close();
    await settle(h);
    expect(calls).toEqual(["protect"]);
    expect(h.url()).toBe(PLAN);
    expect(h.marker()).toBeNull();
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN);
  });

  it("normal close steps over the entry each cycle; no dead Back step accumulates", async () => {
    const h = historyModel();
    const { o, calls } = owner(h);
    await settle(h);
    for (let i = 0; i < 5; i++) {
      o.open(i % 2 ? "edit:9" : "create");
      o.close();
      await settle(h);
    }
    expect(calls).toEqual([]);
    expect(h.index()).toBe(1);
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN);
  });

  it("dispose stops listening and cancels the deferred load check", async () => {
    const h = historyModel();
    const { o, calls } = owner(h);
    o.dispose();
    await settle(h);
    expect(calls).toEqual([]);
    expect(h.index()).toBe(1);
  });
});

describe("KF002-M1 — inactive editor entries", () => {
  it("reload on a clean editor's entry: the stale entry is stepped over, so one Back reaches Run", async () => {
    const h = historyModel();
    const a = owner(h);
    await settle(h);
    a.o.open("create");
    h.reload(); // document reload: old listeners are gone, the entry survives
    const b = owner(h); // the new page's owner; no editor is open
    await settle(h);
    expect(h.url()).toBe(PLAN);
    expect(h.marker()).toBeNull();
    expect(b.calls).toEqual([]);
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN);
  });

  it("Forward onto a closed editor's entry doesn't reopen it and leaves no dead Back step", async () => {
    const h = historyModel();
    const { o, calls } = owner(h);
    await settle(h);
    o.open("create");
    o.close();
    await settle(h); // stepped back; the old entry remains as a forward entry
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN);
    h.userForward();
    await settle(h);
    expect(h.url()).toBe(PLAN);
    h.userForward(); // onto the old editor entry
    await settle(h);
    expect(calls).toEqual([]);
    expect(o.isOwning).toBe(false);
    expect(h.marker()).toBeNull(); // landed back on the real Plan entry
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN); // no extra Back needed
  });

  it("only this feature's markers are skipped; ordinary entries are left alone", async () => {
    const h = historyModel();
    const { o } = owner(h);
    await settle(h);
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN);
    h.userForward();
    await settle(h);
    expect(h.url()).toBe(PLAN);
    expect(o.isOwning).toBe(false);
  });
});

describe("KF002-M2 — opening while a step back is still in flight", () => {
  it("open A → close A → open B before the traversal → traversal → close B → Back reaches Run", async () => {
    const h = historyModel();
    const { o, calls } = owner(h, () => true);
    await settle(h);
    o.open("create");
    o.close(); // queues the step back over A's entry
    o.open("edit:B"); // before that traversal has happened
    h.flush();
    expect(h.marker()).toMatchObject({ key: "edit:B" });
    expect(o.isOwning).toBe(true);
    o.close();
    await settle(h);
    expect(h.marker()).toBeNull();
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN);
    expect(calls).toEqual([]);
  });

  it("same key reopened before the traversal is not adopted from the entry being left", async () => {
    const h = historyModel();
    const { o } = owner(h);
    await settle(h);
    o.open("create");
    const first = h.marker()!.token;
    o.close();
    o.open("create");
    h.flush();
    expect(h.marker()).toMatchObject({ key: "create" });
    expect(h.marker()!.token).not.toBe(first);
    o.close();
    await settle(h);
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN);
  });

  it("protected Back on the reopened editor works after the earlier traversal settles", async () => {
    const h = historyModel();
    const { o, calls } = owner(h, () => true);
    await settle(h);
    o.open("create");
    o.close();
    o.open("edit:B");
    h.flush();
    h.userBack();
    h.flush();
    expect(calls).toEqual(["protect"]);
    expect(h.marker()).toMatchObject({ key: "edit:B" });
    expect(h.url()).toBe(PLAN);
  });

  it("clean Back on the reopened editor closes it", async () => {
    const h = historyModel();
    const { o, calls } = owner(h);
    await settle(h);
    o.open("create");
    o.close();
    o.open("edit:B");
    h.flush();
    h.userBack();
    h.flush();
    expect(calls).toEqual(["close"]);
    expect(h.url()).toBe(PLAN);
  });

  it("dispose/remount while the step back is pending: the new owner recognises the pop as ours", async () => {
    const h = historyModel();
    const a = owner(h);
    await settle(h);
    a.o.open("create");
    a.o.close(); // traversal queued
    a.o.dispose(); // remount before it lands
    const b = owner(h);
    b.o.open("create"); // the remounted page has the editor open again
    h.flush();
    expect(b.calls).toEqual([]); // the step back is not mistaken for a user Back
    expect(b.o.isOwning).toBe(true);
    expect(h.marker()).toMatchObject({ key: "create" });
    b.o.close();
    await settle(h);
    h.userBack();
    await settle(h);
    expect(h.url()).toBe(RUN);
  });

  it("closing a deferred open before the traversal cancels it without pushing", async () => {
    const h = historyModel();
    const { o } = owner(h);
    await settle(h);
    o.open("create");
    o.close();
    o.open("edit:B");
    o.close(); // closed again before anything landed
    await settle(h);
    expect(h.marker()).toBeNull();
    expect(h.index()).toBe(1);
    expect(o.isOwning).toBe(false);
  });

  it("a missed pop is recovered so a deferred open still happens", async () => {
    const h = historyModel();
    const { o } = owner(h);
    await settle(h);
    o.open("create");
    o.close();
    o.open("edit:B");
    // The traversal happens but its pop is lost (listener detached and reattached).
    h.reload();
    h.flush();
    await vi.advanceTimersByTimeAsync(1600);
    expect(h.marker()).toMatchObject({ key: "edit:B" });
  });
});

describe("EditorHistoryOwner — Back several entries at once", () => {
  async function typed() {
    const h = historyModel();
    let dirty = false;
    const a = owner(h, () => dirty);
    await settle(h);
    a.o.open("create");
    dirty = true;
    return { h, ...a, clean: () => { dirty = false; } };
  }

  it("a protected editor survives a jump past the page: walked back to, asked once, router never told", async () => {
    const t = await typed();
    const token = t.h.marker()!.token;
    t.h.userJump(-2);
    await settle(t.h);
    expect(t.h.url()).toBe(PLAN);
    expect(t.h.marker()?.token).toBe(token);
    expect(t.calls).toEqual(["protect"]);
    expect(t.h.routed).toEqual([]);
    expect(t.h.entries.map((e) => e.url)).toEqual([RUN, PLAN, PLAN]); // nothing truncated or added
  });

  it("two queued presses landing one at a time keep the draft, and Back still works after discard", async () => {
    const t = await typed();
    t.h.userBack();
    t.h.userBack();
    await settle(t.h);
    expect(t.h.url()).toBe(PLAN);
    expect(t.h.marker()?.key).toBe("create");
    expect(t.h.entries).toHaveLength(3);
    t.clean();
    t.o.close();
    await settle(t.h);
    expect(t.h.index()).toBe(1);
    t.h.userBack();
    await settle(t.h);
    expect(t.h.url()).toBe(RUN);
    expect(t.h.routed.at(-1)).toBe(RUN);
  });

  it("a second owner on the page does not step over the held entry", async () => {
    const h = historyModel();
    const other = owner(h);
    const mine = owner(h, () => true);
    await settle(h);
    mine.o.open("create");
    h.userJump(-2);
    await settle(h);
    expect(h.marker()?.key).toBe("create");
    expect(mine.calls).toEqual(["protect"]);
    expect(other.calls).toEqual([]);
  });

  it("a clean editor lets a jump through to the router", async () => {
    const t = await typed();
    t.clean();
    t.h.userJump(-2);
    await settle(t.h);
    expect(t.h.url()).toBe(RUN);
    expect(t.h.routed).toEqual([RUN]);
  });
});
