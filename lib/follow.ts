// Auto Follow and Recenter (KF-080), kept apart on purpose. Follow keeps the live cue in view as the show advances; the person scrolling away
// (look-ahead) pauses it without a fight; "Return to live" is the one obvious way back. Scrolling never moves keyboard focus: that is the point.
export interface FollowState { auto: boolean; paused: boolean }
export type FollowEvent = "toggle" | "userScrolled" | "returnToLive" | "liveMoved";
export const initialFollow: FollowState = { auto: false, paused: false };

export function stepFollow(s: FollowState, e: FollowEvent): { state: FollowState; scroll: boolean } {
  switch (e) {
    case "toggle": return { state: { auto: !s.auto, paused: false }, scroll: !s.auto };
    case "userScrolled": return s.auto && !s.paused ? { state: { ...s, paused: true }, scroll: false } : { state: s, scroll: false };
    case "returnToLive": return { state: { ...s, paused: false }, scroll: true };
    case "liveMoved": return { state: s, scroll: s.auto && !s.paused };
  }
}
/** Words for the control, so the state is never only a colour. */
export function followLabel(s: FollowState): string {
  return !s.auto ? "Auto Follow: off" : s.paused ? "Auto Follow: paused while you look ahead" : "Auto Follow: on";
}
