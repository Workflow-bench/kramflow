import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// R1 F7: the helpers are reachable from the pages people use. SOURCE-LEVEL wiring checks only (the components themselves have mounted tests under qa/p2-r1/); they keep a helper from
// silently becoming dead code again.
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
describe("R1 F7 entry points", () => {
  it("the freshness QR is on each intended print page, with the pack that page is", () => {
    for (const [file, pack] of [["app/e/[eventId]/operator/cue-sheet/print/page.tsx", "cue-sheet"], ["components/readiness/call-sheet-page.tsx", "call-sheet"], ["app/e/[eventId]/operator/cue-sheet/emergency/page.tsx", "emergency"]] as const) {
      const s = read(file);
      expect(s, file).toContain('from "@/components/insight/freshness-qr"');
      expect(s, file).toContain(`pack="${pack}"`);
    }
  });
  it("Settings shows effective access under Collaborators and the support context under Event Details; the Brief page is in the nav", () => {
    const s = read("app/e/[eventId]/settings/page.tsx");
    expect(s).toMatch(/section === "collaborators" && <AccessExplanation/);
    expect(s).toMatch(/section === "details" && <SupportContextPanel/);
    expect(read("lib/nav/destinations.ts")).toContain('path: "/brief"');
    expect(read("app/e/[eventId]/brief/page.tsx")).toContain("BriefView");
  });
  it("the notification preview embeds the blast radius and the archive dialog embeds the review; the records page embeds the notice summary", () => {
    expect(read("components/cue-sheet/notify-dialog.tsx")).toContain("<BlastRadiusView");
    expect(read("components/cue-sheet/session-lifecycle-dialog.tsx")).toContain("<ArchiveReviewNote");
    expect(read("components/records/records-view.tsx")).toContain("<NotificationDigest");
  });
  it("every pure helper now has a production consumer", () => {
    const consumers: Record<string, string[]> = {
      "@/lib/domain/effective-access": ["components/insight/effective-access-panel.tsx"], "@/lib/support/diagnostics": ["components/insight/support-context-panel.tsx"], "@/lib/insight/blast-radius": ["components/cue-sheet/notify-dialog.tsx"],
      "@/lib/insight/handover": ["lib/server/insight-data.ts"], "@/lib/insight/executive": ["lib/server/insight-data.ts"], "@/lib/insight/alerts": ["components/records/records-view.tsx"], "@/lib/plan/archive-review": ["components/cue-sheet/session-lifecycle-dialog.tsx"],
      "@/lib/server/freshness-token": ["app/api/events/[eventId]/freshness-qr/route.ts"],
    };
    for (const [mod, files] of Object.entries(consumers)) for (const f of files) expect(read(f), `${f} -> ${mod}`).toContain(`from "${mod}"`);
  });
  it("no new write surface sends a raw fetch with 'Not sent' or 'not saved' wording", () => {
    for (const f of ["components/records/records-view.tsx", "components/forms/connections-panel.tsx", "components/cue-sheet/copy-dialog.tsx", "components/cue-sheet/deleted-cues-dialog.tsx", "components/cue-sheet/templates-dialog.tsx", "components/cue-sheet/notify-dialog.tsx", "components/readiness/script-blocks-panel.tsx", "components/forms/event-defaults-panel.tsx"])
      expect(read(f), f).not.toMatch(/Not sent|not saved on the server|It was not saved/);
  });
});
