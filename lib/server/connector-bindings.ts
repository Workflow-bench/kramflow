import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "@/lib/server/db-errors";
import { isUnsafeHost, resolveFeedConfig, type BoundDestination, type FeedConfig, type FeedSetup } from "@/lib/integrations/feed-adapter";

// Server-controlled destination bindings (F1). One row ties (event, key) to the host a connector may call and the NAME of the server secret it may present there. Rows are installed by
// an operator with the service role; no route lets an event owner create or edit one, so an owner cannot reach a credential or a destination nobody authorised for their event.
// Until a binding is installed, every path refuses BEFORE any secret is read or any network is touched.
type Row = Record<string, unknown>;
export type BindingLookup = { ok: true; dest: BoundDestination } | { ok: false; reason: "not_installed" | "revoked" | "invalid" | "unavailable"; disabled?: boolean };

export async function loadBinding(db: SupabaseClient, eventId: string, key: string): Promise<BindingLookup> {
  const { data, error } = await db.from("integration_destinations").select("key, host, secret_ref, revoked_at").eq("event_id", eventId).eq("key", key).maybeSingle();
  if (error) return { ok: false, reason: "unavailable", disabled: notEnabled(error) };
  if (!data) return { ok: false, reason: "not_installed" };
  const r = data as Row;
  if (r.revoked_at) return { ok: false, reason: "revoked" };
  const host = String(r.host ?? "").toLowerCase();
  const secretRef = r.secret_ref == null ? null : String(r.secret_ref);
  if (isUnsafeHost(host) || host.includes("/") || host.includes("*") || (secretRef !== null && !/^[A-Z][A-Z0-9_]{2,60}$/.test(secretRef))) return { ok: false, reason: "invalid" };
  return { ok: true, dest: { key, host, secretRef } };
}
/** Destinations an event may choose from. Host is shown so a person knows where data is read from; the secret reference is not returned. */
export async function listBindings(db: SupabaseClient, eventId: string): Promise<{ key: string; label: string; host: string }[] | null> {
  const { data, error } = await db.from("integration_destinations").select("key, label, host, revoked_at").eq("event_id", eventId);
  if (error) return null;
  return ((data ?? []) as Row[]).filter((r) => !r.revoked_at).map((r) => ({ key: String(r.key), label: String(r.label ?? r.key), host: String(r.host) }));
}
export type TargetResult = { ok: true; config: FeedConfig } | { ok: false; code: "destination_not_installed" | "destination_revoked" | "destination_invalid" | "destinations_unavailable"; disabled: boolean };
export async function resolveTarget(db: SupabaseClient, eventId: string, setup: FeedSetup): Promise<TargetResult> {
  const b = await loadBinding(db, eventId, setup.binding);
  if (b.ok) return { ok: true, config: resolveFeedConfig(setup, b.dest) };
  return { ok: false, disabled: b.disabled === true, code: b.reason === "not_installed" ? "destination_not_installed" : b.reason === "revoked" ? "destination_revoked" : b.reason === "invalid" ? "destination_invalid" : "destinations_unavailable" };
}
export const TARGET_MESSAGE: Record<string, string> = {
  destination_not_installed: "No destination with that name is installed for this event. An administrator installs destinations; nothing was contacted.",
  destination_revoked: "That destination was turned off by an administrator. Nothing was contacted.",
  destination_invalid: "That destination's installed settings are not valid. Nothing was contacted.",
  destinations_unavailable: "Couldn't read the installed destinations. Nothing was contacted.",
};

/** Like listBindings but a FAILED lookup is reported as a failure, never as an empty list. */
export async function listBindingsChecked(db: SupabaseClient, eventId: string): Promise<{ ok: true; items: { key: string; label: string; host: string }[] } | { ok: false }> {
  const items = await listBindings(db, eventId);
  return items === null ? { ok: false } : { ok: true, items };
}
