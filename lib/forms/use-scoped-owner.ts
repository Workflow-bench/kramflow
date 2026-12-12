"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { makeMutations, type MutationsCtx } from "@/components/cue-sheet/mutation-context";
import type { Attempt } from "@/lib/plan/mutation-tracker";

// One owner of drafts, save attempts and in-flight answers for ONE scope (an account, or an event + an account) and ONE generation. When the scope key changes (switch, sign-out,
// lost access) a NEW owner replaces the old one during render, with its own tracker and a generation number that is never reused, so A -> B -> A is a different owner the second time.
// The old owner's tracker is disposed: a request already sent is not cancelled or misreported, its answer just reaches a disposed tracker and stays silent. Same Strict Mode contract as
// the shared tracker (setup attaches, cleanup disposes). Nothing is stored in browser storage or history.
let GENERATION = 0;
interface Owner { key: string; gen: number; mutations: MutationsCtx }

export function useScopedOwner(key: string): { gen: number; mutations: MutationsCtx; genRef: { readonly current: number } } {
  const [owner, setOwner] = useState<Owner | null>(null);
  let cur = owner;
  if (!cur || cur.key !== key) {
    cur = { key, gen: ++GENERATION, mutations: makeMutations(() => {}) };
    setOwner(cur);
  }
  const gen = cur.gen;
  const mutations = cur.mutations;
  const genRef = useRef(0);
  useEffect(() => { genRef.current = gen; });
  useEffect(() => {
    mutations.tracker.attach();
    return () => mutations.tracker.dispose();
  }, [mutations]);
  return { gen, mutations, genRef };
}

/** The live attempt of this owner for one key (read straight from its tracker). */
export function useOwnerAttempt(m: MutationsCtx, key: string): Attempt | null {
  const all = useSyncExternalStore(m.tracker.subscribe, m.tracker.getSnapshot, m.tracker.getSnapshot);
  return all.find((a) => a.key === key) ?? null;
}

/** Every live attempt of this owner (a screen with several keys, such as one rename per room, reads them together). */
export function useOwnerAttempts(m: MutationsCtx): Attempt[] {
  return useSyncExternalStore(m.tracker.subscribe, m.tracker.getSnapshot, m.tracker.getSnapshot);
}
