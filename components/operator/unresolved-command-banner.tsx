"use client";

import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useUnresolvedCommands } from "@/lib/store";
import type { Unresolved } from "@/lib/live-command-client";

const LABEL: Record<string, string> = {
  next: "Next", previous: "Previous", togglePause: "Hold/Resume", start: "Start", finish: "Finish", jumpTo: "Jump", selectSession: "Switch session", correctTimer: "Timer correction",
  claimControl: "Take control", releaseControl: "Release control", handoffControl: "Hand over", requestControl: "Ask for control", resetSession: "Reset session",
  setAlert: "Alert", dismissAlert: "Dismiss alert", setNotes: "Notes",
};

/**
 * A command whose outcome we do not know. It may have applied. Nothing is resent by itself; the person can look
 * (read-only), send the SAME command again only when the server records command ids, or dismiss.
 */
export function UnresolvedCommandBanner({
  unresolved,
  canSendAgain,
  onCheck,
  onSendAgain,
  onDismiss,
}: {
  unresolved: Unresolved;
  canSendAgain: boolean;
  onCheck: () => void;
  onSendAgain: () => void;
  onDismiss: () => void;
}) {
  const name = LABEL[unresolved.action] ?? unresolved.action;
  return (
    <div role="alert" data-unresolved-command className="flex flex-col gap-2 rounded-control border border-status-orange/30 bg-status-orange/10 px-3 py-3">
      <p className="text-console-sm font-medium text-status-orange">
        {name} may or may not have gone through.
      </p>
      <p className="text-console-meta text-status-orange/90">
        We didn&apos;t get a reliable answer ({unresolved.why === "timeout" ? "no answer in time" : unresolved.why === "network" ? "the connection dropped" : unresolved.why === "server-error" ? "the server reported a problem" : "an unreadable answer"}). Look at the show before pressing it again, so the cue isn&apos;t skipped twice. It was not sent again.
      </p>
      {unresolved.retryRefused && (
        <p className="text-console-meta text-status-orange" data-retry-refused>
          The retry was refused{unresolved.retryRefused.code === "receipts_required" ? " (the server can't keep a receipt right now)" : ""} and wrote nothing. The first attempt&apos;s result is still unknown.
        </p>
      )}
      {unresolved.looked && <p className="text-console-meta text-muted">{unresolved.looked.text}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={onCheck} loading={unresolved.checking}>
          Check
        </Button>
        {canSendAgain && (
          <Button variant="secondary" size="sm" onClick={onSendAgain} loading={unresolved.resending} disabled={unresolved.checking || unresolved.resending}>
            Send the same command again
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          I&apos;ve checked
        </Button>
      </div>
    </div>
  );
}

/**
 * Every command whose outcome is unknown, one banner each, oldest first. Shared by Run and Remote so both behave the
 * same. Each button acts on ITS command only; resolving or dismissing one never touches another.
 */
export function UnresolvedCommands() {
  const { list, check, sendAgain, dismiss } = useUnresolvedCommands();
  const toast = useToast();
  if (list.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-unresolved-list={list.length}>
      {list.map((u) => (
        <UnresolvedCommandBanner
          key={u.commandId}
          unresolved={u}
          canSendAgain={u.idempotent && !u.checking && !u.resending}
          onCheck={() => void check(u.commandId)}
          onSendAgain={async () => {
            const ok = await sendAgain(u.commandId);
            if (!ok) toast.info("The retry didn't settle it. The first attempt's result is still unknown.");
          }}
          onDismiss={() => dismiss(u.commandId)}
        />
      ))}
    </div>
  );
}
