// Where transient messages appear (KF-044). On the screens where someone is CALLING a show (Run and Remote) the bottom of the screen is where Go, Next and the clocks are, so
// messages go to the top, under the header, and never over them. Everywhere else they keep the usual bottom corner.
const CALLER_SCREENS = /^\/e\/[^/]+\/(operator|remote)\/?$/;
export type ToastPlacement = "top-right" | "bottom-right";
export const toastPlacement = (pathname: string | null | undefined): ToastPlacement => (pathname && CALLER_SCREENS.test(pathname) ? "top-right" : "bottom-right");

/** On a caller screen at most this many messages are shown at once, each clamped to two lines, so the stack can never reach down over Go or Next (KF-044). The rest are not lost: they time out as usual. */
export const MAX_CALLER_TOASTS = 2;
/**
 * A toast that carries an action (Undo, Take Over) is never hidden by this cap: hiding it would take the action away before its time ran out (KF-04). Only plain messages are capped.
 * `isPinned` says which items carry an action; without it every item counts as plain.
 */
export const visibleToasts = <T,>(items: readonly T[], placement: ToastPlacement, isPinned: (item: T) => boolean = () => false): T[] => {
  if (placement !== "top-right") return [...items];
  const plain = items.filter((i) => !isPinned(i)).slice(-MAX_CALLER_TOASTS);
  return items.filter((i) => isPinned(i) || plain.includes(i));
};
