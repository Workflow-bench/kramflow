// The ONE way the app leaves for the start page after a CONFIRMED sign-out (Settings 10 R1 M4). Two things matter:
//   * a seam: the auth provider calls `leaveToStart`, so a test can observe the navigation without a real page change;
//   * no second trap: pages with unsaved work attach a beforeunload "Leave site?" warning. By the time this runs the person has already decided (the provider asked BEFORE it sent anything) and the server has already ended the
//     session, so a second Stay/Leave question can only strand a page whose session is gone. A capture-phase listener, registered before any page's, swallows that warning for this one navigation.
import { isLeaving, markLeaving } from "@/lib/auth/leaving";
import { trace } from "@/lib/auth/trace";
let installed = false;
function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("beforeunload", (e) => { if (isLeaving()) { trace("navigate:beforeunload-swallowed"); e.stopImmediatePropagation(); } }, { capture: true });
}
install();

// WHY THERE IS A "leaving" FLAG. Found with a real browser (Settings 10 R1 M4): with unsaved work the Settings/Plan editors own one extra history entry. When the sign-out clears the account, their risk drops to none and they used to
// step back over that entry (history.back()), a navigation of its own that CANCELED the pending navigation to "/" (net::ERR_ABORTED) and stranded a signed-out page. The history owner now leaves its entry alone while the app is
// leaving (lib/auth/leaving.ts), so this makes exactly one navigation. (An earlier idea, asking again every few hundred milliseconds, was dropped: a repeat can itself cancel a slow navigation that is still loading.)
export function leaveToStart(): void {
  install();
  markLeaving();
  trace("navigate:assign");
  window.location.assign("/");
}
