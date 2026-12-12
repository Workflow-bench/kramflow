"use client";

import { useEffect, useRef, useState } from "react";
import { setReceiptsHint, useConnectionStatus, useEventStore, useLiveStateKnown } from "@/lib/store";
import { useLiveClock } from "@/lib/time-reference/use-live-clock";
import { useControlLock } from "@/lib/use-control-lock";
import { useCan, useEventId, useEventRole } from "@/lib/event-context";
import { deriveAuthority, type AuthorityView, type HandoffRequest, type HolderKnowledge } from "@/lib/control-authority";

// What the Run and Remote screens say about who may drive the show (KF-130). The live row gives the
// holder's device and heartbeat; GET /api/live/authority adds the server's clock, the holder's name
// when the claim record names that exact device, and any pending request. If that read fails the
// strip still works from the live row and simply does not show a name: unknown stays unknown.
//
// TIME: the age of a lease is judged ONLY against the shared server-time reference (lib/time-reference, the same
// clock that drives the timers and the clock-health badge). While that reference is not recent and undisturbed
// ("synced") the age is NOT judged at all: the strip says it cannot check, instead of treating raw device time as
// correct. A failed poll of /api/live/authority no longer touches the clock: it only means no name/request/receipt
// information this round, and the last good answer is dropped after a bounded time.

const POLL_MS = 10_000;
const ASKED_MS = 5 * 60_000;

/**
 * What the authority read said, bound to the exact identity it described: the event and the holder DEVICE it saw.
 * It is only ever used while the live row names that same event and device, and is dropped in the same render
 * in which that identity changes (never "after paint"), so a name or request can never be shown for another holder.
 */
interface ServerInfo {
  eventId: string;
  controllerId: string | null;
  holder: HolderKnowledge | null;
  request: HandoffRequest | null;
  receipts: boolean;
}

const SERVER_INFO_MAX_AGE_MS = 40_000;

export function useControlAuthority() {
  const eventId = useEventId();
  const role = useEventRole();
  const { state, requestControl: requestFromStore } = useEventStore();
  // May this person call the show HERE (event-wide or on the active show)? UI only: the server decides every command (KF-133).
  const canDrive = useCan("live.call", state.activeSessionId || undefined);
  const connection = useConnectionStatus();
  const known = useLiveStateKnown();
  const { clientId } = useControlLock(state);
  const clock = useLiveClock();
  // `at` is MONOTONIC (performance.now), so a device wall-clock jump cannot extend or cut the life of the metadata.
  const [server, setServer] = useState<(ServerInfo & { at: number }) | null>(null);
  // Identity the metadata above belongs to. When the holder (or event) changes, reset it NOW, during this render.
  const [scope, setScope] = useState({ eventId, controllerId: state.controllerId });
  if (scope.eventId !== eventId || scope.controllerId !== state.controllerId) {
    setScope({ eventId, controllerId: state.controllerId });
    setServer(null);
  }
  const [asked, setAsked] = useState<{ controllerId: string | null; at: number } | null>(null);
  // Responses can arrive out of order: only the newest REQUEST's answer may change anything.
  // `settled` is the newest request that has finished in ANY way (answer, error, bad body): anything older that
  // answers afterwards is obsolete even if the newer request failed.
  const seq = useRef({ issued: 0, settled: 0 });

  const holderKey = state.controllerId ?? "";
  useEffect(() => {
    if (!canDrive) return;
    let cancelled = false;
    const controller = new AbortController();
    async function load() {
      const mine = ++seq.current.issued;
      const settle = () => {
        if (cancelled || mine < seq.current.settled) return false; // obsolete: a newer request already finished
        seq.current.settled = mine;
        return true;
      };
      try {
        const res = await fetch(`/api/live/authority?eventId=${encodeURIComponent(eventId)}`, { cache: "no-store", signal: controller.signal });
        const j = (await res.json().catch(() => null)) as { ok?: boolean; serverNow?: string; controllerId?: string | null; holder?: HolderKnowledge | null; request?: HandoffRequest | null; capabilities?: { receipts?: boolean } } | null;
        if (!settle()) return;
        if (!res.ok || !j || j.ok !== true || typeof j.serverNow !== "string" || !Number.isFinite(Date.parse(j.serverNow))) return; // nothing is kept from a bad answer
        const caps = j.capabilities?.receipts === true;
        setReceiptsHint(eventId, caps); // a statement about the server, not about any holder
        // The rest describes the holder the SERVER saw. It binds only if that is the holder this screen has now.
        if ((j.controllerId ?? null) !== (holderKey || null)) return;
        setServer({ eventId, controllerId: holderKey || null, holder: j.holder ?? null, request: j.request ?? null, receipts: caps, at: performance.now() });
      } catch {
        settle(); // a failed poll still settles its place in the order; it changes nothing about the clock
      }
    }
    void load();
    const id = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      controller.abort();
      clearInterval(id);
    };
  }, [eventId, canDrive, holderKey]);

  // Information from the last good poll expires, so a long outage never keeps showing an old name or request.
  useEffect(() => {
    const id = setInterval(() => setServer((cur) => (cur && performance.now() - cur.at >= SERVER_INFO_MAX_AGE_MS ? null : cur)), 5_000);
    return () => clearInterval(id);
  }, []);
  // Belt and braces: even within the render that still holds an old object, it is used only for the identity it describes.
  const fresh = server && server.eventId === eventId && server.controllerId === state.controllerId ? server : null;

  const nowMs = clock?.nowMs ?? NaN;
  const iRequested = !!asked && asked.controllerId === state.controllerId && Number.isFinite(nowMs) && nowMs - asked.at < ASKED_MS;
  const view: AuthorityView = deriveAuthority({
    role,
    canDrive,
    clientId,
    known: known && connection === "connected" && !!clock,
    unknownReason: !known || !clock ? "loading" : connection === "reconnecting" ? "reconnecting" : "disconnected",
    controllerId: state.controllerId,
    claimedAt: state.controllerClaimedAt,
    now: nowMs,
    clockTrusted: clock?.health === "synced",
    holder: fresh?.holder ?? { name: null, bound: false },
    request: fresh?.request ?? null,
    iRequested,
  });

  return {
    view,
    clientId,
    /** The server has said it records command ids (a hint: the server enforces it per command). */
    receipts: fresh?.receipts === true,
    async requestControl(reason?: string): Promise<boolean> {
      const ok = await requestFromStore(reason);
      if (ok) setAsked({ controllerId: state.controllerId, at: Number.isFinite(nowMs) ? nowMs : Date.now() });
      return ok;
    },
  };
}
