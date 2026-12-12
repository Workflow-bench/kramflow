"use client";

import { useEffect, useId, useState } from "react";
import type { RealtimePostgresChangesPayload } from "@supabase/supabase-js";
import { supabaseBrowser, realtimeReady } from "./supabase/client";
import { holderFromLog } from "./control-authority";

// "Who currently has control" resolves from activity_log's actor_name, but ONLY from a claim row whose
// device marker names the CURRENT holder's exact device id (see lib/control-authority.ts holderFromLog).
// The name of whoever claimed most recently is not necessarily the name of the current holder (a hand-off
// moves the lease without a claim by the new holder), so an unmarked or mismatched row yields null: the
// caller shows "another operator", never a wrong name. The id itself lives on live_state, not the name:
// "Who currently has control" is not a column on
// live_state itself — live_state is publicly readable by no-login TV
// displays, so it deliberately carries only the anonymous per-tab
// controllerId (see migration-pilot-readiness-v2.sql). activity_log is
// operator-only after that same migration's RLS fix, so a real name is
// safe to resolve from it.
export function useControllerName(eventId: string, controllerId: string | null): string | null {
  // Only ever set from the async load() below or the realtime callback,
  // never synchronously in the effect body — the null-when-unclaimed case
  // is handled by the `controllerId ? name : null` return instead of a
  // synchronous reset here.
  const [name, setName] = useState<string | null>(null);
  // Per-instance topic (PR #71): supabase-js returns the same channel object for a repeated topic, so a second mounted
  // consumer (Controls and the session picker both resolve the holder's name) threw "cannot add postgres_changes callbacks
  // after subscribe()", and one consumer's cleanup removed the other's channel.
  const instanceId = useId();

  useEffect(() => {
    if (!controllerId) return;

    const client = supabaseBrowser();
    let cancelled = false;
    let channel: ReturnType<typeof client.channel> | null = null;

    async function load() {
      const { data } = await client
        .from("activity_log")
        .select("action, detail, actor_name")
        .eq("event_id", eventId)
        .in("action", ["claimControl", "handoffControl", "requestControl", "releaseControl"])
        .order("created_at", { ascending: false })
        .limit(30);
      const holder = holderFromLog((data ?? []) as { action: string; detail: string | null; actor_name: string | null }[], controllerId);
      if (!cancelled) setName(holder.bound ? holder.name : null);
    }
    load();

    // Belt-and-suspenders: reacts the instant the claim row lands, rather
    // than waiting on this effect to re-run off live_state's own realtime
    // update (which normally arrives around the same time anyway). Must
    // await realtimeReady() before subscribing — activity_log's RLS is
    // authenticated-members-only, and a channel that joins before the
    // signed-in session is attached joins as anon and never receives rows.
    realtimeReady().then(() => {
      if (cancelled) return;
      channel = client
        .channel(`controller-name:${eventId}:${instanceId}`)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "activity_log", filter: `event_id=eq.${eventId}` },
          (payload: RealtimePostgresChangesPayload<{ action: string; actor_name: string | null }>) => {
            const row = payload.new as { action: string };
            // Any lease-changing row: re-read, so the name always matches the device that holds it now.
            if (["claimControl", "handoffControl", "requestControl", "releaseControl"].includes(row.action) && !cancelled) void load();
          }
        )
        .subscribe();
    });

    return () => {
      cancelled = true;
      if (channel) client.removeChannel(channel);
    };
  }, [eventId, controllerId, instanceId]);

  return controllerId ? name : null;
}
