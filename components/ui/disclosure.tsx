import { cn } from "@/lib/utils";

// The accepted Settings disclosure (first used for "Where records come from" in Defaults, then Auditoriums' Deleted list): a native
// <details>/<summary> whose WHOLE summary row is the target (hover, focus ring, 44px on a coarse pointer), an optional one-line
// description and status beside the title, and a bordered body. Native details keep Enter/Space, find-in-page and no extra JS.
//
// Anatomy: summary = title (optionally a real heading via `heading`) + status (never hidden by closing) + description; body = children.
// Variants: none. Controlled use: pass `open` and `onToggle` exactly as for <details>. Any data-* or aria-* prop lands on <details>.
type DetailsProps = Omit<React.DetailsHTMLAttributes<HTMLDetailsElement>, "title"> & Record<`data-${string}`, string | boolean | undefined>;
export function Disclosure({
  title,
  description,
  status,
  heading,
  className,
  bodyClassName,
  summaryClassName,
  children,
  ...details
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Short state beside the title (loading, failed, out of date, a count). Stays visible when closed. */
  status?: React.ReactNode;
  /** Render the title as h3 or h4 (inline) when the disclosure is a section of the page. */
  heading?: "h3" | "h4";
  className?: string;
  bodyClassName?: string;
  summaryClassName?: string;
  children: React.ReactNode;
} & DetailsProps) {
  const H = heading ?? "span";
  return (
    <details className={cn("rounded-panel border border-line-soft", className)} {...details}>
      <summary
        className={cn(
          "cursor-pointer rounded-panel px-fit-4 py-3 text-console-sm text-primary hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11",
          summaryClassName
        )}
      >
        <H className="inline text-console-sm font-medium [overflow-wrap:anywhere]">{title}</H>
        {status ? <> <span className="text-console-meta">{status}</span></> : null}
        {description ? <span className="block text-console-meta text-muted-2">{description}</span> : null}
      </summary>
      <div className={cn("border-t border-line-soft px-fit-4 py-3", bodyClassName)}>{children}</div>
    </details>
  );
}
