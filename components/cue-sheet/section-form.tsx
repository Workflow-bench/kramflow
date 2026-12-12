"use client";

import { useEffect, useRef } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { MAX_SECTION_LABEL } from "@/lib/sections";
import type { SectionState } from "@/lib/section-create";

// Add section (inventory KF-019). The form is controlled by the Plan page so a
// rejected, unresolved or closed-and-reopened form keeps what was typed. The
// destination session is stated, not inferred: the viewed session is not
// always the one running.

export interface SectionFormValues {
  label: string;
  startTime: string;
  allowDuplicateName: boolean;
}

export function SectionForm({
  destination,
  destinationIsLive,
  values,
  onChange,
  state,
  onSubmit,
  onCancel,
  onCheck,
  onRetry,
  onStopTracking,
}: {
  destination: string;
  destinationIsLive: boolean;
  values: SectionFormValues;
  onChange: (next: SectionFormValues) => void;
  state: SectionState;
  onSubmit: () => void;
  onCancel: () => void;
  onCheck: () => void;
  onRetry: () => void;
  onStopTracking: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const focusName = () => formRef.current?.querySelector("input")?.focus();
  const sending = state.phase === "sending";
  const unresolved = state.phase === "unknown";
  const locked = sending || unresolved;
  const rejected = state.rejected;
  const duplicate = rejected?.code === "duplicate-name";

  // A refusal about a field puts the cursor back where it needs fixing.
  useEffect(() => {
    if (rejected?.errors.label) focusName();
  }, [rejected]);

  const a = state.attempt;
  const why = a?.why;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!locked) onSubmit();
      }}
      className="flex flex-col gap-4"
      aria-busy={sending}
      ref={formRef}
    >
      <p className="text-console-sm text-muted">
        Adding to <strong className="text-primary font-medium">{destination}</strong>
        {!destinationIsLive && <span className="text-muted-2"> · the session you are viewing, not the live one</span>}
      </p>
      <FormField label="Section name" error={rejected?.errors.label}>
        <Input
          value={locked && a ? a.label : values.label}
          readOnly={locked}
          maxLength={MAX_SECTION_LABEL * 2}
          onChange={(e) => onChange({ ...values, label: e.target.value, allowDuplicateName: false })}
          placeholder="e.g. Keynote"
          autoComplete="off"
          data-initial-focus
        />
      </FormField>
      <FormField label="Start time (optional)" error={rejected?.errors.startTime}>
        <Input
          value={locked && a ? (a.startTime ?? "") : values.startTime}
          readOnly={locked}
          onChange={(e) => onChange({ ...values, startTime: e.target.value })}
          placeholder="e.g. 9:30 AM — leave blank for no start time"
          autoComplete="off"
          inputMode="text"
        />
      </FormField>
      <p className="text-console-meta text-muted-2 -mt-2">Leave the start time blank if this section should not set its own start.</p>

      {rejected && !rejected.errors.label && !rejected.errors.startTime && (
        <div role="alert" className="text-console-sm text-status-red">
          {rejected.message}
          {duplicate && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => onChange({ ...values, allowDuplicateName: true })} disabled={values.allowDuplicateName}>
                {values.allowDuplicateName ? "Will add a second one — press Add section" : "Add one with the same name anyway"}
              </Button>
            </div>
          )}
        </div>
      )}

      {sending && (
        <p role="status" className="text-console-sm text-muted">
          Adding the section… waiting for the server.
        </p>
      )}
      {unresolved && a && (
        <div role="alert" className="rounded-panel border border-line bg-card px-3 py-3 text-console-sm flex flex-col gap-2">
          <p className="text-primary font-medium">We couldn’t confirm “{a.label}”.</p>
          <p className="text-muted">
            {why === "bad-response" ? "The server answered, but not with the section we expected. " : why === "timeout" ? "The server did not answer in time. " : why === "server-error" ? "The server reported a problem. " : "The connection dropped. "}
            The section may or may not exist. Nothing is sent again unless you choose to.
          </p>
          {a.checkedNotFound && <p className="text-muted">The last check found no record of it yet. It may still arrive.</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onCheck} loading={a.checking}>
              Check whether it exists
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={onRetry} disabled={a.checking}>
              Try again (same section)
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onStopTracking} disabled={a.checking}>
              Stop tracking
            </Button>
          </div>
          <p className="text-console-meta text-muted-2">“Try again” is safe: the server recognises this exact section and will not make a second one. “Stop tracking” forgets this attempt; if it did succeed, the section will still show up after a reload.</p>
        </div>
      )}

      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" loading={sending} disabled={unresolved}>
          Add section
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {unresolved || sending ? "Close" : "Cancel"}
        </Button>
      </div>
    </form>
  );
}
