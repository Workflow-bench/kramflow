import { cn } from "@/lib/utils";

// The one heading pair for a Settings section: a semantic h2 with a short description, and h3 for the groups inside it. Event Details, Defaults and Auditoriums all use these,
// so the three read as one product (same type scale and spacing; nothing new in the theme).
export function SectionHeader({ title, description, id, className }: { title: string; description?: React.ReactNode; id?: string; className?: string }) {
  return (
    <header className={cn("flex flex-col gap-1", className)}>
      <h2 id={id} className="text-console-lg text-primary">{title}</h2>
      {description ? <p className="text-console-meta text-muted-2 max-w-prose">{description}</p> : null}
    </header>
  );
}

export function GroupHeading({ children, id, className }: { children: React.ReactNode; id?: string; className?: string }) {
  return <h3 id={id} className={cn("text-console-md text-primary", className)}>{children}</h3>;
}
