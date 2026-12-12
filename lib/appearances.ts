import type { Requirement } from "@/lib/domain/requirements";
import type { Session } from "@/lib/types";

// Presenter appearances (KF-195). A cue that names a presenter is one APPEARANCE; the person is a row on the crew list that many
// appearances may point at. This lists the cues that name a presenter but have no appearance recorded yet, so one press can create them
// without retyping, and a second press creates nothing.
export interface AppearanceSuggestion {
  cueId: string;
  showId: string;
  cueTitle: string;
  presenter: string;
  stage: string | null;
  mic: string | null;
}

export function suggestAppearances(sessions: readonly Session[], requirements: readonly Requirement[]): AppearanceSuggestion[] {
  const have = new Set(requirements.filter((r) => !r.removedAt && r.kind === "person" && r.scope.level === "cue" && r.scope.id).map((r) => r.scope.id as string));
  const out: AppearanceSuggestion[] = [];
  for (const s of sessions) {
    if (s.archivedAt || s.cancelledAt) continue;
    for (const p of s.items) {
      const name = p.presenter?.replace(/\s+/g, " ").trim();
      if (!name || p.status === "cut" || p.type === "break" || have.has(p.id)) continue;
      out.push({ cueId: p.id, showId: s.id, cueTitle: p.title, presenter: name, stage: null, mic: p.audio.mic ? "Mic needed (from the cue)" : null });
    }
  }
  return out;
}
