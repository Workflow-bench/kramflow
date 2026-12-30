import { useId } from "react";
import { cn } from "@/lib/utils";

// Canonical checkbox — Broadcast Center hand-rolled this three times over
// (acknowledgement, persistent, schedule-for-later) with its own inline
// className string; this is the one implementation every checkbox in the
// product should use, matching Input/Select/Textarea's own focus-ring and
// disabled treatment rather than each caller redefining it.
//
// Settings 04–12 (2026-12): the whole label is the hit area, and on a coarse
// pointer it is at least 44px tall (not for `hideLabel`, whose callers sit in
// dense table rows). An optional `description` sits under the label and is
// announced with the box (aria-describedby); `describedBy` adds an outside
// description (for example a reason the box is locked). `inputProps` passes
// data-* hooks and ids through to the real <input>.
export function Checkbox({
  checked,
  onChange,
  label,
  description,
  describedBy,
  disabled,
  // Cue Sheet's row-selection checkbox needs the accessible name without
  // spending row width on visible text (the row already reads "select"
  // from context) — same "sr-only, not absent" a11y treatment the color-
  // tag dot uses, rather than a second, label-less checkbox implementation.
  hideLabel,
  className,
  labelClassName,
  inputProps,
  onClick,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: React.ReactNode;
  /** Secondary text under the label, announced with the checkbox. */
  description?: React.ReactNode;
  /** Id(s) of an element elsewhere that also describes the checkbox. */
  describedBy?: string;
  disabled?: boolean;
  hideLabel?: boolean;
  className?: string;
  /** Text style of the label; defaults to the muted console size. */
  labelClassName?: string;
  inputProps?: React.InputHTMLAttributes<HTMLInputElement> & Record<`data-${string}`, string | boolean | undefined>;
  /** Raw onClick passthrough — Cue Sheet's row checkbox needs it to capture
   *  shiftKey for range-select (onChange events carry no modifier keys),
   *  without preventDefault-ing the click itself (see that call site's own
   *  comment on the real-checkbox-state bug preventDefault causes here). */
  onClick?: (e: React.MouseEvent<HTMLInputElement>) => void;
}) {
  const id = useId();
  const descId = description ? `${id}-desc` : undefined;
  const describe = [descId, describedBy].filter(Boolean).join(" ") || undefined;
  return (
    <label
      className={cn(
        // The words move under the box, at full width, when enlarged text leaves too little beside it.
        "flex flex-wrap gap-2",
        description ? "items-start" : "items-center",
        !hideLabel && "[@media(pointer:coarse)]:min-h-11",
        disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer",
        className
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onClick={onClick}
        aria-describedby={describe}
        {...inputProps}
        onChange={(e) => onChange(e.target.checked)}
        className={cn(
          "h-4 w-4 shrink-0 rounded-control border-line bg-background accent-accent cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background",
          description && "mt-0.5",
          !hideLabel && "[@media(pointer:coarse)]:h-5 [@media(pointer:coarse)]:w-5",
          inputProps?.className
        )}
      />
      <span className={cn("min-w-0 grow basis-[min(7rem,100%)] [overflow-wrap:anywhere]", hideLabel && "sr-only")}>
        <span className={cn("block text-console-sm text-muted", labelClassName)}>{label}</span>
        {description && <span id={descId} className="mt-0.5 block text-console-meta text-muted-2">{description}</span>}
      </span>
    </label>
  );
}
