// A confirmed sign-out could not remove all of the account's local work (KF-17). The person is told BEFORE the page leaves, and the same warning must still be there on the page they land on. One boolean in
// sessionStorage (never an account id, text or count) carries it across that navigation. Where even that cannot be stored, the warning shown before leaving is the only one, and this says so by returning false.
const KEY = "kramflow-discard-incomplete";
const ss = (): Storage | null => { try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; } };
export function rememberIncompleteDiscard(): boolean {
  const s = ss();
  if (!s) return false;
  try { s.setItem(KEY, "1"); return s.getItem(KEY) === "1"; } catch { return false; }
}
export function incompleteDiscardRemembered(): boolean { try { return ss()?.getItem(KEY) === "1"; } catch { return false; } }
export function forgetIncompleteDiscard(): void { try { ss()?.removeItem(KEY); } catch { /* nothing to forget */ } }
