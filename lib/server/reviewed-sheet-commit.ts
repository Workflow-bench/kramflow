import "server-only";
import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { recordImportProvenance } from "@/lib/server/import-provenance";
import { checkCueSheetIntegrity, commitCueSheet, parsedCueSheetSchema, validateRows } from "@/lib/server/cue-sheet-commit";

// POST { eventId, sheet } — saves rows an operator has already reviewed in the
// browser (the AI import's confirm step, and the CSV/paste import). No parsing
// or model call happens here: the browser's preview is never trusted, so the
// rows are re-validated from scratch (same row schema as the Excel path, plus
// cross-reference checks) before anything is written. Like the Excel import it
// replaces the affected sessions' items wholesale, through the same single
// database function (import_cue_sheet).
export async function handleReviewedSheetCommit(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const auth = await requireEventAccess(typeof body.eventId === "string" ? body.eventId : null, "editor");
  if (auth instanceof NextResponse) return auth;

  const parsed = parsedCueSheetSchema.safeParse(body.sheet);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: `Invalid cue sheet: ${parsed.error.issues[0]?.message ?? "bad shape"}` }, { status: 400 });
  }
  const sheet = { ...parsed.data, programs: parsed.data.programs.map((p) => ({ ...p, curtains: p.curtains ?? null, color_tag: p.color_tag ?? null })) } as Parameters<typeof checkCueSheetIntegrity>[0];
  if (sheet.programs.length === 0) return NextResponse.json({ ok: false, error: "Nothing to import." }, { status: 400 });
  const rowErrors = validateRows(sheet.programs);
  if (rowErrors.length > 0) return NextResponse.json({ ok: false, error: "Validation failed", errors: rowErrors }, { status: 400 });
  const integrityError = checkCueSheetIntegrity(sheet);
  if (integrityError) return NextResponse.json({ ok: false, error: integrityError }, { status: 400 });

  const result = await commitCueSheet(auth.eventId, auth.userId, sheet);
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  const provenance = await recordImportProvenance(auth.eventId, auth.userId, "reviewed import", { sessions: result.sessionsWritten, cues: result.programsWritten, firstSessionId: Object.values(result.sessionIds ?? {})[0] });
  return NextResponse.json({
    ok: true,
    provenance,
    sessionsWritten: result.sessionsWritten,
    programsWritten: result.programsWritten,
    sessionIds: result.sessionIds,
  });
}
