import { handleReviewedSheetCommit } from "@/lib/server/reviewed-sheet-commit";

// POST { eventId, sheet } — saves what the operator confirmed on the AI
// import review screen. Shared with the CSV/paste import; see
// lib/server/reviewed-sheet-commit.ts.
export const POST = handleReviewedSheetCommit;
