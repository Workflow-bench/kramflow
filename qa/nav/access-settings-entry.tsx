// R3 (review H3): the ACTUAL Settings page inside the ACTUAL event access guard, as the event layout mounts it, optionally under
// the REAL AuthProvider and its sign-out question. A body portal through EventPortal stands in for the session popover's dialogs.
// Outside world scripted (access-guard-fixture.ts on the Settings 12 world). SYNTHETIC: no real account, session, event or server.
/* eslint-disable @typescript-eslint/no-explicit-any */
import "./access-guard-fixture";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "../../components/auth/auth-context"; // the real provider by relative path (the alias may be a stub)
import { setSessionUserId } from "@/lib/auth/session-identity";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { EventAccessProvider, EventPortal } from "@/lib/event-access";
import { ToastProvider } from "@/components/ui/toast";
import SettingsPage from "@/app/e/[eventId]/settings/page";

const w = window as any;
const sess = (id: string) => ({ user: { id, email: `${id}@example.com`, user_metadata: { name: id } }, access_token: "synthetic-only" });
let cb: any = null;
w.__sb = { callback: (f: any) => { cb = f; }, session: () => sess(w.__cfg.uid ?? "user-aaaa"), emit: (id: string) => cb?.("SIGNED_IN", sess(id)) };
w.__logouts = 0;
const inner = window.fetch;
window.fetch = ((input: any, init: any) => {
  if (String(input).split("?")[0] === "/api/auth/logout") { w.__logouts++; return Promise.resolve(new Response(JSON.stringify({ ok: true, scope: "local" }), { status: 200, headers: { "content-type": "application/json" } })); }
  return inner(input, init);
}) as typeof fetch;
w.__setUser = (id: string | null) => setSessionUserId(id);
setSessionUserId(w.__cfg.uid ?? "user-aaaa");
const Portal = () => <EventPortal><div data-portal-private>Private Gala popover</div></EventPortal>;
const page = (
  <EventSummaryProvider>
    <EventAccessProvider eventId="event-1">
      <SettingsPage />
      <Portal />
    </EventAccessProvider>
  </EventSummaryProvider>
);
// bodyLevel: render straight into <body>, as Next does in production (the app's own dialogs are then body-level siblings of the page).
const host = w.__cfg.bodyLevel ? document.body : document.getElementById("root")!;
createRoot(host).render(<ToastProvider>{w.__cfg.realAuth ? <AuthProvider>{page}</AuthProvider> : page}</ToastProvider>);
