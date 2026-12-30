// The REAL AuthProvider (identity controller, sign-out request helpers, session-identity store, work-risk question dialog) mounted with only the outside world scripted: the auth event source (supabase client stub, set in the test)
// and fetch for the two logout routes. Nothing else is replaced. Settings 10 R1 M1/M4.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
// The harness replaces the module alias "@/components/auth/auth-context" with a stub; the REAL provider is imported by its relative path.
import { AuthProvider, useAuth } from "../../components/auth/auth-context";
import { registerWorkRisk, type WorkRisk } from "@/lib/nav/work-risk";
import { registerLiveWork, type WorkItem } from "@/lib/private-drafts";
import { signOutDiscardPending } from "@/lib/auth/sign-out-pending";
import { DiscardNotice } from "../../components/auth/discard-notice";

const w = window as any;
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
/** A readable access token whose session_id claim is `sid` (so two sessions of one account are different sessions). */
const token = (sid: string) => `${b64({ alg: "none" })}.${b64({ session_id: sid })}.sig`;
const sess = (id: string, sid: string) => ({ user: { id, email: `${id}@example.com`, user_metadata: { name: id } }, access_token: token(sid) });
let cb: any = null; let current: any = sess("user-aaaa", "sess-a1");
w.__sb = { callback: (f: any) => { cb = f; w.__subs = (w.__subs || 0) + 1; }, session: () => current, emit: (event: string, id: string, sid: string) => { current = sess(id, sid); cb?.(event, current); }, signedOut: () => { current = null; cb?.("SIGNED_OUT", null); } };

if (location.hash.includes("signedout")) current = null; // the page the person lands on after leaving: nobody is signed in

type Held = { path: string; body: any; resolve: (r: Response) => void; reject: (e: Error) => void };
const calls: { path: string; body: any }[] = []; const held: Held[] = [];
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
window.fetch = ((input: any, init: any) => {
  const path = String(input);
  if (path !== "/api/auth/logout" && path !== "/api/auth/logout-all") throw new Error(`unexpected network ${path}`);
  const body = init?.body ? JSON.parse(init.body) : null; calls.push({ path, body });
  return new Promise<Response>((resolve, reject) => held.push({ path, body, resolve, reject }));
}) as typeof fetch;
const ackLocal = () => J(200, { ok: true, scope: "local" });
const ackGlobal = (h: Held) => J(200, { ok: true, scope: "global", accountId: h.body.accountId, attemptId: h.body.attemptId });
w.__net = {
  calls: () => calls.slice(), held: () => held.map((h) => ({ path: h.path, body: h.body })),
  ack: (i: number) => { const h = held.splice(i, 1)[0]; h.resolve(h.path === "/api/auth/logout" ? ackLocal() : ackGlobal(h)); },
  respond: (i: number, status: number, body: unknown) => { const h = held.splice(i, 1)[0]; h.resolve(J(status, body)); },
  lose: (i: number) => { const h = held.splice(i, 1)[0]; h.reject(new Error("lost")); },
};
let risk: WorkRisk = "none";
registerWorkRisk("Test page", () => risk);
w.__setRisk = (r: WorkRisk) => { risk = r; };
// KF-17: work an open page holds in memory (the Records page registers the same kind of source).
w.__live = [] as WorkItem[];
registerLiveWork(() => w.__live);

const results: Record<string, unknown> = {}; w.__results = results;
w.__discardPending = () => signOutDiscardPending(); // the page that started a discarding sign-out takes no edits while this is true
function Probe() {
  const a = useAuth();
  useEffect(() => {
    w.__act = {
      lock: (k: string) => { void a.lock().then((x) => { results[k] = x; }); },
      global: (k: string, acct: string, att: string) => { void a.signOutEverywhere(acct, att, (late) => { results[`${k}:late`] = late; }).then((x) => { results[k] = x; }); },
    };
  });
  return <p data-identity>{a.identity?.id ?? "none"}</p>;
}
function Root() {
  const [on, setOn] = useState(true);
  useEffect(() => { w.__remount = (v: boolean) => setOn(v); }, []);
  return on ? <><DiscardNotice /><AuthProvider><Probe /></AuthProvider></> : <p data-unmounted>unmounted</p>;
}
createRoot(document.getElementById("root")!).render(<Root />);
