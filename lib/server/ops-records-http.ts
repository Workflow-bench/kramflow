import "server-only";
import { NextResponse } from "next/server";
import type { WriteResult } from "@/lib/server/ops-records";

/** One mapping from a write outcome to an answer, so every records route says the same thing the same way. */
export function writeResponse(r: WriteResult, okStatus = 200): NextResponse {
  switch (r.kind) {
    case "ok": return NextResponse.json({ ok: true, record: r.record }, { status: okStatus });
    case "invalid": return NextResponse.json({ ok: false, code: "invalid", error: "Check the highlighted fields.", errors: r.errors }, { status: 400 });
    case "not_found": return NextResponse.json({ ok: false, code: "not_found", error: "That record isn't available." }, { status: 404 });
    case "conflict": return NextResponse.json({ ok: false, code: "conflict", error: "Someone changed this first. Review the latest version and try again.", current: r.current }, { status: 409 });
    case "illegal_move": return NextResponse.json({ ok: false, code: "illegal_move", error: `It can't go from ${r.from ?? "its current state"} to ${r.to}.` }, { status: 409 });
    case "refused": return NextResponse.json({ ok: false, code: "refused", error: r.reason }, { status: 409 });
    case "reason_required": return NextResponse.json({ ok: false, code: "reason_required", error: "This can't be undone. Say why (at least 3 characters)." }, { status: 400 });
    case "forbidden": return NextResponse.json({ ok: false, code: r.code, error: r.reason }, { status: r.code === "system_only" || r.code === "not_yours" || r.code === "needs_plan_edit" ? 403 : 409 });
    case "id_conflict": return NextResponse.json({ ok: false, code: "id_conflict", error: "That id was already used for something different. Nothing new was saved." }, { status: 409 });
    case "full": return NextResponse.json({ ok: false, code: "refused", error: "The seats for this are already taken." }, { status: 409 });
    case "unavailable": return NextResponse.json({ ok: false, code: "atomic_unavailable", error: "The safe way to make this decision is not installed on this database yet, so it was not made. Nothing was changed." }, { status: 501 });
    case "disabled": return NextResponse.json({ ok: false, code: "disabled", error: "This isn't enabled on this database yet. Nothing was saved." }, { status: 501 });
    default: return NextResponse.json({ ok: false, error: "Something went wrong. Nothing was changed." }, { status: 500 });
  }
}
