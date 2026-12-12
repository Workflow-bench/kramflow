import "server-only";
import type { Session } from "@/lib/types";
import type { ContactDelivery } from "@/lib/data/sessions";
import type { EventRole } from "@/lib/server/require-event-access";

// Who may receive which fields (inventory KF-287). One decision point for what a response may carry; every
// delivery path (plan API, display view, exports, issued snapshots, AI retrieval) asks it BEFORE the data is
// serialised, so interface filtering is never the only barrier.
//
// Presenter contact is the one restricted field today:
//   members     editor and owner only. A viewer never receives it.
//   display     a share-link display receives it only on the backstage (green-room) screen of a link that the
//               owner explicitly created as "backstage". Public links, and every other screen, never do.
//   AI          never. Retrieval for AI features sends has-contact booleans at most (tested).
//   issued      never stored in a snapshot (lib/plan/snapshot.ts).

export type Audience =
  | { kind: "member"; role: EventRole }
  | { kind: "display-link"; linkAudience: "public" | "backstage"; displayType?: string };

export function contactDelivery(a: Audience): ContactDelivery {
  if (a.kind === "member") return a.role === "viewer" ? "omit" : "include";
  return a.linkAudience === "backstage" && a.displayType === "green-room" ? "include" : "omit";
}

/** Defence in depth: remove contacts from sessions that were fetched for a wider audience than the one answered. */
export function stripContacts(sessions: Session[]): Session[] {
  return sessions.map((s) => ({ ...s, items: s.items.map((p) => (p.presenterContact === null ? p : { ...p, presenterContact: null })) }));
}

/** A row's share-link audience. Anything not explicitly "backstage" is public: fail closed. */
export function linkAudienceOf(row: { audience?: unknown }): "public" | "backstage" {
  return row.audience === "backstage" ? "backstage" : "public";
}
