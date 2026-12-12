// The REAL Settings page with the REAL AuthProvider (identity controller, sign-out request helpers, the shared sign-out question, the real work-risk registry) and the real Navigation workspace, with only the auth EVENT SOURCE and the logout
// routes scripted (Settings 11: combined leave and sign-out guard). The page's other data is scripted by qa/nav/details-fixture.ts as in the other Settings harnesses.
/* eslint-disable @typescript-eslint/no-explicit-any */
import "./details-fixture";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "../../components/auth/auth-context"; // the real provider by relative path (the alias is replaced by a stub in the shared build)
import { registerWorkRisk, type WorkRisk } from "@/lib/nav/work-risk";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { ToastProvider } from "@/components/ui/toast";
import SettingsPage from "@/app/e/[eventId]/settings/page";

const w = window as any;
const sess = (id: string) => ({ user: { id, email: `${id}@example.com`, user_metadata: { name: id } }, access_token: "synthetic-only" });
let cb: any = null; let current: any = sess("user-aaaa");
w.__sb = { callback: (f: any) => { cb = f; }, session: () => current, emit: (id: string) => { current = sess(id); cb?.("SIGNED_IN", current); } };
const calls: { path: string; body: any }[] = [];
const inner = window.fetch;
window.fetch = ((input: any, init: any) => {
  const path = String(input).split("?")[0];
  if (path === "/api/auth/logout" || path === "/api/auth/logout-all") {
    const body = init?.body ? JSON.parse(init.body) : null; calls.push({ path, body }); w.__logoutSeen?.(path, body); // reported to the test process as well: the page leaves for the start page afterwards
    return Promise.resolve(new Response(JSON.stringify(path === "/api/auth/logout" ? { ok: true, scope: "local" } : { ok: true, scope: "global", accountId: body.accountId, attemptId: body.attemptId }), { status: 200, headers: { "content-type": "application/json" } }));
  }
  return inner(input, init);
}) as typeof fetch;
w.__logout = { calls: () => calls.slice() };
let other: WorkRisk = "none";
registerWorkRisk("Another workspace (test)", () => other);
w.__setOtherRisk = (r: WorkRisk) => { other = r; };
if (w.__cfg.uid) setSessionUserId(w.__cfg.uid);
if (w.__cfg.stored) for (const [k, v] of Object.entries(w.__cfg.stored as Record<string, string>)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
createRoot(document.getElementById("root")!).render(<ToastProvider><AuthProvider><EventSummaryProvider><SettingsPage /></EventSummaryProvider></AuthProvider></ToastProvider>);
