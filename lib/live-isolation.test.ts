import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// KF-247, 408: scrolling, following a script, or reviewing a position must never advance the show. These surfaces are read-only by construction; this guard fails
// if one of them is ever given a way to call a live command. A deliberate, documented binding would be added to ALLOWED here, with a reason, in a reviewed change.
const ROOTS = ["components/lens", "components/readiness/script-page.tsx", "components/readiness/script-blocks-panel.tsx", "app/e/[eventId]/lens", "app/e/[eventId]/script"];
const ALLOWED: string[] = []; // no script or review surface is bound to Go
const FORBIDDEN = [/\/api\/live/, /sendLiveCommand/, /\bgoNext\b/, /live-command-client/, /control-authority/, /display-engine\/(hold|timer)/];

function files(path: string): string[] {
  const full = join(process.cwd(), path);
  const st = statSync(full);
  if (st.isFile()) return [path];
  return readdirSync(full).flatMap((n) => files(join(path, n)));
}
describe("script and review surfaces cannot fire live commands", () => {
  for (const root of ROOTS) {
    for (const f of files(root).filter((x) => /\.(tsx?|ts)$/.test(x))) {
      it(`${f} makes no live-command call`, () => {
        const src = readFileSync(join(process.cwd(), f), "utf8");
        for (const re of FORBIDDEN) expect(re.test(src) && !ALLOWED.includes(f), `${f} matches ${re}`).toBe(false);
      });
    }
  }
});
