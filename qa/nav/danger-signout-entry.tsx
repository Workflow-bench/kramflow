// The REAL Settings page with a pending or unconfirmed Danger Zone request under the REAL AuthProvider and its shared
// sign-out question (Settings 12 R1). Only the auth event source, the logout routes and the Danger routes are scripted.
// SYNTHETIC: no real account, session, event or server.
/* eslint-disable @typescript-eslint/no-explicit-any */
import "./danger-fixture";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "../../components/auth/auth-context"; // the real provider by relative path (the alias is a stub in the shared build)
import { setSessionUserId } from "@/lib/auth/session-identity";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { ToastProvider } from "@/components/ui/toast";
import SettingsPage from "@/app/e/[eventId]/settings/page";

const w = window as any;
const sess = (id: string) => ({ user: { id, email: `${id}@example.com`, user_metadata: { name: id } }, access_token: "synthetic-only" });
let cb: any = null;
const current: any = sess("user-aaaa");
w.__sb = { callback: (f: any) => { cb = f; }, session: () => current, emit: (id: string) => cb?.("SIGNED_IN", sess(id)) };
const inner = window.fetch;
window.fetch = ((input: any, init: any) => {
  const path = String(input).split("?")[0];
  if (path === "/api/auth/logout") { w.__logoutSeen?.(path, w.__d.sends.length); return Promise.resolve(new Response(JSON.stringify({ ok: true, scope: "local" }), { status: 200, headers: { "content-type": "application/json" } })); }
  return inner(input, init);
}) as typeof fetch;
if (w.__cfg.uid) setSessionUserId(w.__cfg.uid);
createRoot(document.getElementById("root")!).render(<ToastProvider><AuthProvider><EventSummaryProvider><SettingsPage /></EventSummaryProvider></AuthProvider></ToastProvider>);
