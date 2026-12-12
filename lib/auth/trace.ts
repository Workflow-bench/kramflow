// A diagnostic seam, not behaviour (Settings 10 R1, navigation diagnosis). When a test page defines `window.__kfTrace` (anything with a push method), the sign-out path appends [milliseconds, label] to it, so the ORDER of logout, identity cleanup,
// editor-history cleanup, leave guards and navigation can be recorded in a real browser. With no such array it does nothing, stores nothing and sends nothing.
export function trace(label: string): void {
  if (typeof window === "undefined") return;
  const t = (window as unknown as { __kfTrace?: { push: (e: [number, string]) => unknown } }).__kfTrace;
  if (t && typeof t.push === "function") t.push([Math.round(performance.now()), label]);
}
