// The reason a control is unavailable, in words, next to it (KF-042). Pair with aria-describedby={id} on the control. Renders nothing when the control is available.
export function WhyDisabled({ id, text }: { id: string; text: string | null | false }) {
  return text ? <p id={id} className="text-console-meta text-muted-2" data-why-disabled>{text}</p> : <span id={id} hidden />;
}
