"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { useToast } from "@/components/ui/toast";
import {
  FlaskConical,
  LayoutGrid,
  Megaphone,
  LogOut,
  Calendar,
  Search,
} from "lucide-react";
import { useAuth } from "@/components/auth/auth-context";
import { getLastActionOutcome, getLastActionStatus, useEventStore } from "@/lib/store";
import { useControlLock } from "@/lib/use-control-lock";
import { switchFailureFor } from "@/lib/session-switch";
import { useSessions } from "@/lib/use-sessions";
import { pickableSessions, sessionStateSuffix } from "@/lib/session-visibility";
import { useEventId } from "@/lib/event-context";
import { DISPLAY_TYPES } from "@/lib/display-engine/types";
import { DISPLAY_TYPE_META } from "@/lib/display-engine/display-meta";
import { DESTINATIONS, destinationHref } from "@/lib/nav/destinations";
import { DESTINATION_ICON } from "@/components/operator/nav-icons";
import { requestLeave } from "@/lib/nav/leave-guard";
import { cn } from "@/lib/utils";

interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
  /** Alternative and legacy names the search also finds ("Console" for Run). Never shown as the command's name. */
  aliases?: string[];
}

// Right-sized, not the full "1-2 week" version the design audit estimated:
// no fuzzy search library, no recent-commands memory — just fast
// substring-filtered navigation across the routes and sessions an operator
// actually needs mid-show, which was the concrete gap (jumping between
// items/sessions/displays always meant a full round trip through the top
// nav). Mounted once in app/(operator)/layout.tsx, so Cmd+K works from
// every authenticated operator page.
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const eventId = useEventId();
  const { status, lock } = useAuth();
  const toast = useToast();
  const { selectSession, state: storeState } = useEventStore();
  const { iHaveControl } = useControlLock(storeState);
  const iHaveControlRef = useRef(iHaveControl);
  useEffect(() => { iHaveControlRef.current = iHaveControl; });
  const sessions = pickableSessions(useSessions(), [storeState.activeSessionId]);

  // Mounted once for the whole (operator) route group (including the PIN
  // screen itself, before AuthProvider knows the answer), so it has to
  // gate on auth status directly rather than assuming it's only ever
  // rendered post-unlock.
  const unlocked = status === "unlocked";

  // Cmd+K / Ctrl+K deliberately does NOT use lib/display-engine/use-
  // keyboard-shortcuts' input-exclusion — every real command palette
  // (Linear, GitHub, Raycast) opens from inside a text field too; only the
  // single-letter Operator Dashboard shortcuts (H, arrows) need to stay out
  // of the way of typing.
  useEffect(() => {
    if (!unlocked) return;
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [unlocked]);

  // Reset the search + selection during render (React's documented
  // "adjusting state when a prop changes" pattern, used throughout this
  // codebase — see pin-gate.tsx's wasOpen tracking) rather than in an
  // effect, which would commit a stale first frame then immediately
  // re-render. Only the DOM focus() call is a genuine effect, since
  // focusing can't happen during render.
  const [trackedOpen, setTrackedOpen] = useState(open);
  if (open !== trackedOpen) {
    setTrackedOpen(open);
    if (open) {
      setQuery("");
      setHighlighted(0);
    }
  }

  useEffect(() => {
    if (open) requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const nav = (path: string) => () => {
      // A page holding typed text or an unconfirmed save (Settings -> Event Details) asks before it is left; a pristine page leaves at once.
      if (!requestLeave(() => router.push(path))) router.push(path);
      setOpen(false);
    };
    const routes: Command[] = [
      // Phase 7g: the one canonical destination (DESIGN.md's own "Canonical
      // destination icons" table) missing from this list — every other row
      // here had a way in, but leaving the current event for the event
      // list meant abandoning the keyboard for EventIdentity's "All
      // events" link. Same LayoutGrid icon that link already uses.
      { id: "dashboard", label: "All events", icon: <LayoutGrid className="h-4 w-4" strokeWidth={2} />, run: nav("/dashboard") },
      // Every destination comes from the shared registry (lib/nav/destinations.ts): the canonical name (Run, Plan, …) is the label,
      // the old names (Console, Cue Sheet) stay searchable as aliases, and nothing the header's More list holds is missing here.
      ...DESTINATIONS.map((d) => {
        const Icon = DESTINATION_ICON[d.id];
        const href = destinationHref(eventId, d);
        return {
          id: d.id === "run" ? "console" : d.id === "plan" ? "cue-sheet" : d.id,
          label: d.label,
          hint: d.external ? "Opens in a new tab" : d.id === "plan" ? "Cue sheet" : d.id === "run" ? "Console" : undefined,
          aliases: [...d.aliases, d.description.toLowerCase()],
          icon: <Icon className="h-4 w-4" strokeWidth={2} />,
          run: d.external
            ? () => { window.open(href, "_blank", "noopener,noreferrer"); setOpen(false); }
            : nav(href),
        };
      }),
      // Phase 7g: was a local DISPLAY_COMMAND_ICON map that gave AV and
      // Green Room the same generic Tv icon as General — DISPLAY_TYPE_META
      // (lib/display-engine/display-meta.ts) is the canonical per-type
      // icon source Displays/Broadcast/Screens already consume; this was
      // the one remaining hand-rolled copy, and it had drifted (DESIGN.md's
      // own "Per-display-type icons" table specifies Sliders for AV,
      // Sparkles for Green Room — neither was Tv).
      ...DISPLAY_TYPES.filter((d) => d.value !== "custom").map((d) => {
        const Icon = DISPLAY_TYPE_META[d.value as Exclude<typeof d.value, "custom">].Icon;
        return {
          id: d.value,
          label: `${d.label} display`,
          icon: <Icon className="h-4 w-4" strokeWidth={2} />,
          run: nav(`${d.route}?eventId=${eventId}`),
        };
      }),
      { id: "broadcast", label: "Broadcast Center", aliases: ["displays", "broadcast"], icon: <Megaphone className="h-4 w-4" strokeWidth={2} />, run: nav(`/e/${eventId}/broadcast`) },
      { id: "rehearsal", label: "Open rehearsal", aliases: ["rehearsal mode", "practice", "rehearse"], icon: <FlaskConical className="h-4 w-4" strokeWidth={2} />, run: nav(`/e/${eventId}/rehearsal`) },
    ];
    const sessionCommands: Command[] = sessions.map((s) => ({
      id: `session-${s.id}`,
      label: `Switch to ${s.dayLabel} • ${s.sessionLabel}${sessionStateSuffix(s)}`,
      hint: "Session",
      icon: <Calendar className="h-4 w-4" strokeWidth={2} />,
      // PR #71 reconciliation: selectSession needs this tab to hold control. The palette used to send it blindly and the refusal was
      // only logged. Now it says why nothing changed and points to the session picker, which can take control first.
      run: () => {
        setOpen(false);
        if (!iHaveControlRef.current) {
          toast.error("Not switched. Changing the live session needs control of the show. Use the Active session picker on Run to take control and switch.");
          return;
        }
        void selectSession(s.id).then((ok) => {
          if (ok) return;
          const outcome = getLastActionOutcome(eventId) as { kind?: string; code?: string; message?: string } | null;
          const { failure, text } = switchFailureFor({ status: getLastActionStatus(eventId), localRefusal: outcome?.kind === "rejected" && outcome.code === "degraded" ? outcome.message ?? null : null, code: outcome?.code ?? null });
          (failure.kind === "uncertain" ? toast.info : toast.error)(text);
        });
      },
    }));
    const utilityCommands: Command[] = [
      { id: "lock", label: "Log out", hint: "Sign out of this browser session", icon: <LogOut className="h-4 w-4" strokeWidth={2} />, run: () => { setOpen(false); void lock().then((ok) => { if (!ok) toast.error("Couldn't confirm the log-out. This browser may still be signed in. Try again."); }); } },
    ];
    return [...routes, ...sessionCommands, ...utilityCommands];
  }, [sessions, router, selectSession, lock, eventId, toast]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(q) || (c.aliases ?? []).some((a) => a.includes(q)));
  }, [commands, query]);

  const [trackedQuery, setTrackedQuery] = useState(query);
  if (query !== trackedQuery) {
    setTrackedQuery(query);
    setHighlighted(0);
  }

  function onInputKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlighted((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      filtered[highlighted]?.run();
    }
  }

  return (
    <AnimatePresence>
      {open && unlocked && (
        <motion.div
          role="presentation"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15, ease: "easeOut" }}
          className="fixed inset-0 z-[70] flex items-start justify-center bg-background/80 backdrop-blur-sm pt-[15vh] px-6"
          onClick={() => setOpen(false)}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            initial={{ opacity: 0, scale: 0.97, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -8 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            // kramflow-v3: same material as select.tsx's dropdown — a
            // transient floating layer over a dimmed scrim.
            className="w-full max-w-lg rounded-panel bg-card/90 backdrop-blur-xl border border-line shadow-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 px-4 py-3 border-b border-line">
              <Search className="h-4 w-4 text-muted-2 shrink-0" strokeWidth={2} />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onInputKeyDown}
                placeholder="Jump to a display, session, or tool…"
                aria-label="Command palette search"
                // text-base below sm: — same iOS zoom-on-focus fix as Input
                // and Select's own embedded search field.
                className="flex-1 bg-transparent text-base sm:text-console-sm text-primary placeholder:text-muted-2 outline-none"
              />
              <kbd className="text-console-meta text-muted-2 border border-line rounded px-1.5 py-0.5">Esc</kbd>
            </div>
            <div className="max-h-80 overflow-y-auto py-2">
              {filtered.length === 0 && (
                <p className="text-console-sm text-muted-2 px-4 py-6 text-center">No matches.</p>
              )}
              {filtered.map((cmd, i) => (
                <button
                  key={cmd.id}
                  type="button"
                  onClick={cmd.run}
                  onMouseEnter={() => setHighlighted(i)}
                  className={cn(
                    "w-full flex items-center gap-3 px-4 py-2.5 text-left cursor-pointer",
                    i === highlighted ? "bg-card-hover text-primary" : "text-muted"
                  )}
                >
                  <span className="text-muted-2 shrink-0">{cmd.icon}</span>
                  <span className="flex-1 text-console-sm truncate">{cmd.label}</span>
                  {cmd.hint && <span className="text-console-meta text-muted-2 shrink-0">{cmd.hint}</span>}
                </button>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
