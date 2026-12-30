"use client";

import { useRef, useState } from "react";
import { LogOut, User } from "lucide-react";
import { useAuth } from "@/components/auth/auth-context";
import { useEventRole } from "@/lib/event-context";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { useOptionalToast } from "@/components/ui/toast";

// The one place the signed-in person is shown, separate from the event switcher: who they are (name when they have one, and the
// sign-in email), their role IN THIS EVENT (labelled apart from the account), and Sign out, set off from navigation. It never
// invents profile fields and has no "Manage account" link because no account page exists. Sign out is the app's confirmed flow
// (useAuth().lock → server-confirmed, private data cleared, redirect only after confirmation): while it runs the button is disabled,
// and a failure says plainly that the person is still signed in. There is no extra confirmation when nothing is unsaved; the
// browser's own leave-page protection (beforeunload) still guards unsaved Plan work on the redirect.
const ROLE_LABEL = { owner: "Owner", editor: "Editor", viewer: "Viewer" } as const;

function initials(name: string | null, email: string | null): string | null {
  const src = (name ?? email ?? "").trim();
  if (!src) return null;
  const words = src.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  const letters = (words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] ?? "").slice(0, 2)).toUpperCase();
  return letters || null;
}

export function AccountMenu() {
  const { identity, lock } = useAuth();
  const role = useEventRole();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const toast = useOptionalToast();
  const known = identity?.name || identity?.email || null;
  const letters = initials(identity?.name ?? null, identity?.email ?? null);

  async function signOut() {
    if (busy.current) return; // a second click while the first is in flight does nothing
    busy.current = true;
    setPending(true);
    setFailed(false);
    let ok = false;
    try { ok = await lock(); } catch { ok = false; }
    // On success the page is already navigating away. On failure the sign-out was not confirmed: this browser may or may not still be signed in.
    busy.current = false;
    setPending(false);
    if (!ok) {
      setFailed(true);
      // The question (when there was one) has just closed the menu, so its inline message is not on screen: say it where it stays visible, and say the work is still here.
      toast?.error("Couldn't confirm the sign-out. Whether this browser is still signed in isn't known. Nothing was discarded; your work is still here. Try again.");
    }
  }

  return (
    <Popover
      align="end"
      className="w-72"
      trigger={({ open, toggle, popupId }) => (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          square
          onClick={toggle}
          aria-expanded={open}
          aria-controls={popupId}
          aria-label={known ? `Account: ${known}` : "Account"}
          data-account-trigger
        >
          {letters ?? <User className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />}
        </Button>
      )}
    >
      <div className="px-3 pb-2 pt-1.5">
        <p className="text-console-meta text-muted-2">Signed in as</p>
        {identity ? (
          <>
            {identity.name && <p className="mt-0.5 break-words text-console-sm font-medium text-primary" data-account-name>{identity.name}</p>}
            {identity.email && <p className="break-all text-console-sm text-muted" data-account-email>{identity.email}</p>}
            {!identity.name && !identity.email && <p className="mt-0.5 text-console-sm text-muted">Signed in</p>}
          </>
        ) : (
          <p className="mt-0.5 text-console-sm text-muted">Account details are not loaded yet.</p>
        )}
      </div>
      <div className="border-t border-line-soft px-3 py-2">
        <p className="text-console-meta text-muted-2">Your role in this event</p>
        <p className="text-console-sm text-primary" data-account-role>{ROLE_LABEL[role]}</p>
      </div>
      <div className="border-t border-line-soft pt-1">
        {failed && (
          <p role="alert" className="px-3 pb-1 pt-1 text-console-sm text-status-red">
            Couldn&apos;t confirm the sign-out. Whether this browser is still signed in isn&apos;t known. Try again.
          </p>
        )}
        <button
          type="button"
          onClick={signOut}
          disabled={pending}
          aria-busy={pending || undefined}
          className="flex min-h-11 w-full items-center gap-2.5 px-3 text-left text-console-sm text-primary hover:bg-card-hover transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          <LogOut className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
          {pending ? "Signing out…" : "Sign out"}
        </button>
        <p className="px-3 pb-2 text-console-meta text-muted-2" data-account-signout-note>Ends this browser session; other tabs sharing it are signed out too. Other browsers and devices stay signed in. To end every session, use Settings → Signed-in devices.</p>
      </div>
    </Popover>
  );
}
