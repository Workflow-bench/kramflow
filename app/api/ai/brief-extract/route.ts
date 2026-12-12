import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { aiErrorResponse, guardAi } from "@/lib/server/ai-guard";
import { runStructured } from "@/lib/server/ai";
import { checkLength, DocumentTextError, extractDocumentText } from "@/lib/server/document-text";
import { briefExtractSchema, missingInformation, verifyBriefFacts } from "@/lib/ai/verify";
import { BRIEF_SYSTEM, buildBriefPrompt } from "@/lib/ai/brief-extract";

export const maxDuration = 120;
// POST multipart: eventId plus `file` or `text`. PREVIEW ONLY (KF-330): nothing is written and nothing is promoted. Facts come back with the exact source span, a confidence and an
// uncertainty flag; facts whose quote is not in the document are rejected and said so; what the document did not say is listed. A person reviews and confirms in the screen.
export async function POST(request: Request) {
  let form: FormData;
  try { form = await request.formData(); } catch { return NextResponse.json({ ok: false, error: "Invalid form data" }, { status: 400 }); }
  const ev = form.get("eventId");
  const auth = await requireEventAccess(typeof ev === "string" ? ev : null, "editor");
  if (auth instanceof NextResponse) return auth;
  const blocked = await guardAi(auth.userId, "brief-extract");
  if (blocked) return blocked;
  try {
    const file = form.get("file"), pasted = form.get("text");
    let text: string;
    if (file instanceof File && file.size > 0) text = await extractDocumentText(file);
    else if (typeof pasted === "string") text = checkLength(pasted);
    else return NextResponse.json({ ok: false, error: "Provide a file or some text." }, { status: 400 });
    const ai = await runStructured({ system: BRIEF_SYSTEM, prompt: buildBriefPrompt(text), schema: briefExtractSchema, maxTokens: 8000, effort: "medium" });
    const { accepted, rejected } = verifyBriefFacts(text, ai.facts);
    return NextResponse.json({ ok: true, facts: accepted, rejected: rejected.map((r) => ({ field: r.fact.field, value: r.fact.value, reason: r.reason })), missing: missingInformation(accepted), sourceLength: text.length });
  } catch (err) {
    if (err instanceof DocumentTextError) return NextResponse.json({ ok: false, error: err.message, status: err.status }, { status: err.status });
    return aiErrorResponse(err);
  }
}
