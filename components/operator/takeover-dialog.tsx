"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";

// Taking control from someone who still holds it (KF-132). A reason is required and is recorded with who
// it was taken from. It is one tap and an optional line: this appears only for a takeover, never per cue.
const PRESETS = [
  { id: "stopped", text: "Their device stopped responding" },
  { id: "planned", text: "Planned handover" },
  { id: "emergency", text: "Emergency: I need to run the show now" },
  { id: "other", text: "Other" },
] as const;

export function takeoverReason(preset: string, detail: string): string {
  const base = PRESETS.find((p) => p.id === preset)?.text ?? "";
  const extra = detail.replace(/\s+/g, " ").trim();
  if (preset === "other") return extra;
  return extra ? `${base}: ${extra}` : base;
}

export function TakeoverDialog({
  open,
  holderLabel,
  busy,
  onConfirm,
  onCancel,
  effect,
}: {
  open: boolean;
  holderLabel: string;
  /** A second effect of this takeover, stated with the first (e.g. "It also switches every connected display to Day 2 · PM."). */
  effect?: string;
  busy: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const [preset, setPreset] = useState<string>("stopped");
  const [detail, setDetail] = useState("");
  const reason = takeoverReason(preset, detail);
  const valid = reason.length >= 3 && reason.length <= 200;
  return (
    <Modal open={open} onClose={() => !busy && onCancel()} title="Take over control?" size="sm">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) onConfirm(reason);
        }}
      >
        <p className="text-console-sm text-muted">
          {holderLabel} still has control. Taking over lets you use Next, Previous, Hold, Jump, Start and Finish from here. They will not be able to until they take control back. Your reason is recorded with the takeover.
          {effect ? ` ${effect}` : ""}
        </p>
        <fieldset className="flex flex-col gap-2 border-0 p-0 m-0">
          <legend className="text-console-meta text-muted-2 mb-1">Why?</legend>
          {PRESETS.map((p) => (
            <label key={p.id} className="flex items-center gap-2.5 text-console-sm text-primary cursor-pointer min-h-9">
              <input type="radio" name="takeover-reason" value={p.id} checked={preset === p.id} onChange={() => setPreset(p.id)} className="h-4 w-4 accent-[var(--accent,currentColor)]" />
              {p.text}
            </label>
          ))}
        </fieldset>
        <Input
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder={preset === "other" ? "Say why (required)" : "Add a detail (optional)"}
          aria-label="Reason detail"
          maxLength={120}
          autoComplete="off"
        />
        <div className="flex items-center gap-3">
          <Button type="submit" variant="warning" disabled={!valid} loading={busy}>
            Take Over
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}
