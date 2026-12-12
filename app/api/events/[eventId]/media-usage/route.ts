import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { notEnabled } from "@/lib/server/db-errors";
import { mediaUsage } from "@/lib/domain/doc-rules";

// GET ?assetId= : where a media version is used, before it is replaced or archived (KF-231). Read only.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireCapability((await params).eventId, "plan.read");
  if (auth instanceof NextResponse) return auth;
  const assetId = new URL(request.url).searchParams.get("assetId");
  if (!assetId) return NextResponse.json({ ok: false, error: "Choose a media file." }, { status: 400 });
  const db = supabaseAdmin();
  const asset = await db.from("media_assets").select("id, name, version").eq("id", assetId).eq("event_id", auth.eventId).is("removed_at", null).maybeSingle();
  if (asset.error) return notEnabled(asset.error) ? NextResponse.json({ ok: true, enabled: false }) : NextResponse.json({ ok: false, error: "Couldn't read the media file." }, { status: 503 });
  if (!asset.data) return NextResponse.json({ ok: false, error: "That media file isn't part of this event." }, { status: 404 });
  const [reqs, tech] = await Promise.all([
    db.from("requirements").select("id, title, media_asset_id, scope_level, scope_id, criticality").eq("event_id", auth.eventId).is("removed_at", null),
    db.from("ops_records").select("data").eq("event_id", auth.eventId).eq("kind", "media_tech").is("removed_at", null),
  ]);
  if (reqs.error) return NextResponse.json({ ok: false, error: "Couldn't read where it is used. This is not 'unused'." }, { status: 503 });
  const techRows = tech.error && notEnabled(tech.error) ? [] : tech.error ? null : ((tech.data ?? []) as { data: Record<string, unknown> }[]).map((t) => t.data);
  if (techRows === null) return NextResponse.json({ ok: false, error: "Couldn't read the backup links. This is not 'unused'." }, { status: 503 });
  const u = mediaUsage(assetId, ((reqs.data ?? []) as Record<string, unknown>[]).map((r) => ({ id: r.id as string, title: r.title as string, mediaAssetId: (r.media_asset_id as string | null) ?? null, scopeLevel: r.scope_level as string, scopeId: (r.scope_id as string | null) ?? null, criticality: r.criticality as string })), techRows.map((d) => ({ assetId: String(d.assetId), backupAssetId: d.backupAssetId as string | undefined, destination: d.destination as string | undefined })));
  return NextResponse.json({ ok: true, enabled: true, asset: asset.data, ...u });
}
