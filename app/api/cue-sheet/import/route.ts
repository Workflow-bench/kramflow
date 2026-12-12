import { handleReviewedSheetCommit } from "@/lib/server/reviewed-sheet-commit";

// CSV / pasted-text import, confirm step. The browser parsed and previewed the
// rows; this re-validates and writes them with the same replace-a-session
// contract as the Excel and AI imports.
export const POST = handleReviewedSheetCommit;
