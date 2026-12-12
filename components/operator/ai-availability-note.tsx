"use client";

import { useAiAvailability } from "@/lib/use-ai-enabled";
import { cn } from "@/lib/utils";

// One quiet line where an optional AI action would be, only when it is NOT
// available, so a missing button is never a mystery. Renders nothing while
// the first check is running, and nothing when AI is on (the action itself
// is shown instead). "Off" and "couldn't check" are different messages: only
// the first means the server has no key.
export function AiAvailabilityNote({ what, light = false, className }: { what: string; light?: boolean; className?: string }) {
  const { status, recheck } = useAiAvailability();
  if (status === "unknown" || status === "on") return null;
  const tone = light ? "text-neutral-500" : "text-muted-2";
  return (
    <p role="status" data-ai-note={status} className={cn("text-console-meta print:hidden", tone, className)}>
      {status === "off" ? (
        <>
          {what} {what.endsWith("s") ? "aren’t" : "isn’t"} switched on for this deployment. It needs an Anthropic key set on the server; ask whoever runs the server. Nothing else is affected.{" "}
          {/* A read-only look at the status route (no provider call), throttled; it is how a key added later is picked up on demand. */}
          <button type="button" onClick={recheck} className="underline underline-offset-2 cursor-pointer rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            Check again
          </button>
        </>
      ) : (
        <>
          Couldn’t check whether {what.toLowerCase()} {what.endsWith("s") ? "are" : "is"} available.{" "}
          <button type="button" onClick={recheck} className="underline underline-offset-2 cursor-pointer rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            Check again
          </button>
        </>
      )}
    </p>
  );
}

// Drafting an alert is an owner action on the server (the route answers 403 to anyone else), so anyone
// else is told that here instead of being offered a button that can only fail.
export function AiOwnerOnlyNote({ what, light = false, className }: { what: string; light?: boolean; className?: string }) {
  return (
    <p role="status" data-ai-note="owner-only" className={cn("text-console-meta print:hidden", light ? "text-neutral-500" : "text-muted-2", className)}>
      {what} {what.endsWith("s") ? "are" : "is"} for the event owner. Ask the owner to draft it, or write the message yourself.
    </p>
  );
}
