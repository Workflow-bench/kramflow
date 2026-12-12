// The in-page world for the Settings → Navigation harness (Settings 11). The REAL Settings page, section switcher, header, workspace hook, preference store and shared work-risk registry run unchanged (qa/nav/fixture.ts scripts the
// event reads). This file only (a) counts writes to the navigation preference key so a test can assert "no write until Save", (b) lets a test make the browser's storage misbehave in the ways a browser can (throw on read, throw on
// write, silently drop a write, throw on the read-back AFTER a write), and (c) exposes the shared work-risk registry the sign-out question and the leave guard both read. Nothing here sends anything anywhere.
import "./details-fixture";
export * from "./details-fixture";
import { currentWorkRisk } from "@/lib/nav/work-risk";

/* eslint-disable @typescript-eslint/no-explicit-any */
const w = window as any;
const S = Storage.prototype;
const get = S.getItem, set = S.setItem, rem = S.removeItem;
const isNav = (k: string) => String(k).startsWith("kf.nav.");
const counts = { set: 0, remove: 0, setCalls: [] as string[] };
const mode = { throwGet: false, throwSet: false, silentSet: false, throwGetAfterSet: false, wrote: false };
S.getItem = function (k: string) { if (isNav(k) && (mode.throwGet || (mode.throwGetAfterSet && mode.wrote))) throw new DOMException("denied", "SecurityError"); return get.call(this, k); };
S.setItem = function (k: string, v: string) { if (isNav(k)) { counts.set++; counts.setCalls.push(v); if (mode.throwSet) throw new DOMException("quota", "QuotaExceededError"); if (mode.silentSet) return; mode.wrote = true; } return set.call(this, k, v); };
S.removeItem = function (k: string) { if (isNav(k)) counts.remove++; return rem.call(this, k); };
w.__np = {
  risk: () => currentWorkRisk(),
  counts: () => ({ set: counts.set, remove: counts.remove }),
  setCalls: () => counts.setCalls.slice(),
  raw: (id = "user-aaaa") => get.call(localStorage, `kf.nav.v1.${id}`),
  /** Put a value in storage the way ANOTHER tab would, and (optionally) deliver the browser's own change notification the way a second tab receives it. */
  peer: (value: string | null, notify: boolean, id = "user-aaaa") => { const key = `kf.nav.v1.${id}`; if (value === null) rem.call(localStorage, key); else set.call(localStorage, key, value); if (notify) window.dispatchEvent(new StorageEvent("storage", { key })); },
  fault: (m: Partial<typeof mode>, notify = true) => { Object.assign(mode, m); if (notify) window.dispatchEvent(new StorageEvent("storage", { key: "kf.nav.v1.user-aaaa" })); },
  reset: () => { Object.assign(mode, { throwGet: false, throwSet: false, silentSet: false, throwGetAfterSet: false, wrote: false }); counts.set = 0; counts.remove = 0; counts.setCalls.length = 0; },
  backCalls: 0,
};
// A page that asks to leave by Back would really navigate away; count it instead so the discard that precedes it can be observed.
const hb = History.prototype.back; History.prototype.back = function () { if (w.__np.trapBack) { w.__np.backCalls++; return; } return hb.call(this); };
