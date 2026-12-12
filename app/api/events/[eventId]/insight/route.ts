import { NextResponse } from "next/server";
import { loadContext } from "@/lib/server/readiness-context";
import { buildInsight } from "@/lib/server/insight-data";

// GET : the caller handover brief and (for people who can issue plan versions) the executive overview. Read-only. Anything that could not be read is listed under `unavailable`.
export async function GET(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const headers = { "Cache-Control": "no-store" };
  const l = await loadContext((await params).eventId, { withName: true });
  if (l instanceof NextResponse) return l;
  return NextResponse.json(await buildInsight(l), { headers });
}
