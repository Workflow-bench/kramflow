import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { aiErrorResponse, guardAi } from "@/lib/server/ai-guard";
import { runStructured } from "@/lib/server/ai";
import { checkMapping, mappingDiff, mappingSchema } from "@/lib/ai/verify";
import { buildMappingPrompt, MAPPING_SYSTEM, sampleForModel } from "@/lib/ai/sheet-mapping";

// POST {eventId, headers, rows} (KF-331): propose a column mapping for a spreadsheet the person already has open. PREVIEW ONLY: nothing is imported. The answer carries each proposal's
// confidence and whether it needs review, the columns left unmapped, and a field-level diff of the first rows. Phone numbers and emails in sample values never reach the model.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { eventId?: unknown; headers?: unknown; rows?: unknown } | null;
  const auth = await requireEventAccess(typeof body?.eventId === "string" ? body.eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;
  const headers = Array.isArray(body?.headers) && body!.headers.every((h) => typeof h === "string" && h.length <= 120) ? (body!.headers as string[]).slice(0, 60) : null;
  const rows = Array.isArray(body?.rows) ? (body!.rows as unknown[]).slice(0, 200).filter((r): r is Record<string, string> => !!r && typeof r === "object") : [];
  if (!headers || headers.length === 0) return NextResponse.json({ ok: false, error: "Send the column names." }, { status: 400 });
  const blocked = await guardAi(auth.userId, "sheet-mapping");
  if (blocked) return blocked;
  try {
    const ai = await runStructured({ system: MAPPING_SYSTEM, prompt: buildMappingPrompt(sampleForModel(headers, rows)), schema: mappingSchema, maxTokens: 4000, effort: "low" });
    const check = checkMapping(headers, ai.mappings);
    return NextResponse.json({ ok: true, proposals: check.proposals, dropped: check.dropped, unmapped: check.unmapped, diff: mappingDiff(rows, check.proposals) });
  } catch (err) { return aiErrorResponse(err); }
}
