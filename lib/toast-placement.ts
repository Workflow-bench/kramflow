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

// Notifications must not cover a critical control (the transport, the lease buttons, the unresolved-command banners, the shell header's links and menus). On a caller screen the stack normally sits top right, under the header;
// when that would cover one, it moves to the next corner that covers none, and back is not needed: it stays where it is for as long as it covers nothing. Pure geometry here; the provider measures and applies it.
export type ToastCorner = "top-right" | "bottom-left" | "bottom-right" | "top-left";
export const TOAST_CORNER_ORDER: readonly ToastCorner[] = ["top-right", "bottom-left", "bottom-right", "top-left"];
export interface ToastBox { left: number; top: number; right: number; bottom: number }
export interface ToastInset { top: number; side: number; bottom: number }

export function cornerBox(corner: ToastCorner, size: { w: number; h: number }, view: { w: number; h: number }, inset: ToastInset): ToastBox {
  const w = Math.min(size.w, view.w - 2 * inset.side);
  const left = corner.endsWith("left") ? inset.side : view.w - inset.side - w;
  const top = corner.startsWith("top") ? inset.top : view.h - inset.bottom - size.h;
  return { left, top, right: left + w, bottom: top + size.h };
}
export const overlapArea = (a: ToastBox, b: ToastBox) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
const coverage = (box: ToastBox, critical: readonly ToastBox[]) => critical.reduce((sum, c) => sum + overlapArea(box, c), 0);

/** The corner to show the stack in: the current one while it covers nothing, else the first (in TOAST_CORNER_ORDER) that covers nothing, else the one that covers the least. */
export function chooseCorner(current: ToastCorner, size: { w: number; h: number }, view: { w: number; h: number }, inset: ToastInset, critical: readonly ToastBox[]): ToastCorner {
  const area = (c: ToastCorner) => coverage(cornerBox(c, size, view, inset), critical);
  if (area(current) === 0) return current;
  const free = TOAST_CORNER_ORDER.find((c) => area(c) === 0);
  if (free) return free;
  return [...TOAST_CORNER_ORDER].sort((a, b) => area(a) - area(b))[0];
}
