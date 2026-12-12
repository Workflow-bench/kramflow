"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { trace } from "@/lib/auth/trace";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EditorHistoryOwner } from "@/lib/editor-history-owner";
import { registerWorkRisk } from "@/lib/nav/work-risk";

// Leaving a page that holds work which must not vanish silently (Settings -> Event Details, Defaults and ownership). ONE guard per page covers every form that reports a risk. It uses the app's established pieces and adds no new trap:
//   - reload / tab close: the browser's own "Leave site?" warning, attached only while something is at risk (as the cue editor does);
//   - browser Back / Forward: the SAME history owner the cue editor uses (lib/editor-history-owner.ts). While something is at risk the page owns exactly one
//     entry on top of its own (same URL); Back from it is turned into the discard question; with nothing at risk no entry exists and Back simply leaves;
//   - clicks on links to another page, and navigation started by the command palette (requestLeave): the same question. A pristine page leaves normally.
// Nothing here stores the text anywhere. Discarding says plainly what it does: it drops the text, it does not cancel or undo a save that may already be on its way.
export type LeaveRisk = "none" | "unsaved" | "sending" | "unknown";

const TEXT: Record<Exclude<LeaveRisk, "none">, string> = {
  unsaved: "You have unsaved changes in Settings. Leaving removes the text you entered. Nothing has been sent.",
  sending: "A save in Settings is on its way. Leaving does not cancel it, and this page will not be here to show whether it was applied.",
  unknown: "A save in Settings has no confirmed outcome yet. It may or may not have been applied. Leaving does not cancel or undo it.",
};

type Ask = { mode: "link"; href: string } | { mode: "go"; go: () => void } | { mode: "back" };
let registered: { risk: () => LeaveRisk; ask: (go: () => void) => void } | null = null;

/** For navigation that is not a link click (the command palette). True = the question was shown and `go` runs only if the person confirms; false = nothing is at risk, go now. */
export function requestLeave(go: () => void): boolean {
  if (!registered || registered.risk() === "none") return false;
  registered.ask(go);
  return true;
}

/** `place` names the page in the question ("in Settings" unless said otherwise); only the words change. */
export function useLeaveGuard(risk: LeaveRisk, onDiscard: () => void, place = "Settings") {
  const router = useRouter();
  const [ask, setAsk] = useState<Ask | null>(null);
  const riskRef = useRef(risk);
  const discardRef = useRef(onDiscard);
  const routerRef = useRef(router);
  useEffect(() => { riskRef.current = risk; discardRef.current = onDiscard; routerRef.current = router; });
  const ownerRef = useRef<EditorHistoryOwner | null>(null);
  // Sign-out asks the same question BEFORE it sends anything (lib/nav/work-risk.ts); this page reports its risk to it.
  const placeRef = useRef(place);
  useEffect(() => registerWorkRisk(placeRef.current, () => riskRef.current), []);

  // The question must not outlive its reason: if nothing is at risk any more, it goes away.
  if (ask && risk === "none") setAsk(null);

  useEffect(() => {
    if (risk === "none") return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [risk]);

  useEffect(() => {
    const owner = new EditorHistoryOwner(window, {
      isProtected: () => riskRef.current !== "none",
      onBackClose: () => {},
      onBackProtected: () => setAsk({ mode: "back" }),
    });
    ownerRef.current = owner;
    return () => { owner.dispose(); if (ownerRef.current === owner) ownerRef.current = null; };
  }, []);
  useEffect(() => {
    const owner = ownerRef.current;
    if (!owner) return;
    trace(`leaveGuard:risk=${risk}`);
    if (risk !== "none") owner.open("settings-event-details");
    else owner.close();
  }, [risk]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (riskRef.current === "none" || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      let url: URL;
      try { url = new URL(a.href, window.location.href); } catch { return; }
      if (url.origin !== window.location.origin) return; // another site: the browser's own leave warning covers it
      if (url.pathname === window.location.pathname && url.search === window.location.search) return; // same page (a hash)
      e.preventDefault();
      e.stopPropagation();
      setAsk({ mode: "link", href: url.pathname + url.search + url.hash });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  useEffect(() => {
    const me = { risk: () => riskRef.current, ask: (go: () => void) => setAsk({ mode: "go", go }) };
    registered = me;
    return () => { if (registered === me) registered = null; };
  }, []);

  const confirm = useCallback(() => {
    const a = ask;
    setAsk(null);
    if (!a) return;
    if (a.mode === "link") { routerRef.current.push(a.href); return; }
    if (a.mode === "go") { a.go(); return; }
    // Back: step over our own entry, then take the Back the person asked for. The text is dropped first so the owner no longer protects it.
    discardRef.current();
    ownerRef.current?.close();
    window.history.back();
  }, [ask]);

  const dialog = (
    <ConfirmDialog
      open={!!ask && risk !== "none"}
      title="Leave without saving?"
      description={risk === "none" ? "" : place === "Settings" ? TEXT[risk] : TEXT[risk].replace("in Settings", `on the ${place}`)}
      confirmLabel="Leave"
      cancelLabel="Keep editing"
      tone="danger"
      onConfirm={confirm}
      onCancel={() => setAsk(null)}
    />
  );
  return { dialog };
}
