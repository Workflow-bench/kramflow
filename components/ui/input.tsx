"use client";

import { useFormField } from "./form-field";
import { cn } from "@/lib/utils";

// "lg" is the Remote/TV counterpart to Button's size scale — added so
// Remote's own text fields (jump-to-item, alert text, stage notes) render
// through Input instead of each hand-rolling an h-14/rounded-xl/ring-white
// treatment that drifted from this component's own tokens.
export function Input({
  size = "md",
  className,
  id,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, "size"> & { size?: "md" | "lg" | "public" }) {
  const field = useFormField();
  return (
    <input
      id={id ?? field?.id}
      aria-invalid={ariaInvalid ?? (field?.invalid || undefined)}
      aria-describedby={[ariaDescribedBy, field?.describedBy].filter(Boolean).join(" ") || undefined}
      className={cn(
        "w-full rounded-control bg-background border border-line-field text-primary",
        "placeholder:text-muted-2 outline-none",
        "transition-[border-color,box-shadow] duration-[110ms] ease-out",
        // Focus is the accent, never a status hue — a blue ring on a focused
        // field would read as "this item is next".
        "focus:border-accent focus:ring-[3px] focus:ring-accent/15",
        "disabled:opacity-40 disabled:cursor-not-allowed",
        // text-base (16px) below sm:, not text-console-sm (14px) — under
        // 16px, iOS Safari zooms the whole viewport on focus, which on a
        // form this dense (Add/Edit Item alone has a dozen fields) meant
        // re-zooming out after every single field tap. Desktop keeps the
        // denser Console size; this is a mobile-only floor, not a general
        // size bump (2026-09-01 UI/UX audit finding #25's mobile half).
        size === "md" && "h-9 px-3 text-base sm:text-console-sm [@media(pointer:coarse)]:min-h-11",
        size === "lg" && "h-14 px-4 text-lg rounded-card",
        // Public form field: 48px high, 16px text (no iOS zoom), 10px corners (landing-auth D02).
        size === "public" && "h-12 px-4 text-[16px] rounded-control",
        className
      )}
      {...props}
    />
  );
}
