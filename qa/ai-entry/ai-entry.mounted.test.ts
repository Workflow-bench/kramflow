// @vitest-environment node
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { expect } from "@playwright/test";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, it } from "vitest";

// Mounted tests for the four ACTUAL AI entry points in a real Chromium with a
// scripted fetch. No provider, database or server is involved; every AI and
// store write is recorded, and the tests assert what was and was NOT sent.
// Skipped, loudly, where Chromium cannot launch (it cannot inside the Claude
// sandbox). Run: npx vitest run qa/ai-entry
const root = path.resolve(__dirname, "../..");
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";

beforeAll(async () => {
  try {
    browser = await chromium.launch();
  } catch (e) {
    skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`;
    console.warn(`[ai-entry mounted tests SKIPPED] ${skipReason}`);
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "ai-entry-"));
  await build({
    entryPoints: [path.join(__dirname, "entry.tsx")],
    outfile: path.join(dir, "bundle.js"),
    bundle: true, format: "iife", jsx: "automatic", logLevel: "silent",
    nodePaths: [path.join(root, "node_modules")],
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: 'var process={env:{NODE_ENV:"development"}};' },
    plugins: [{
      name: "stubs",
      setup(b) {
        b.onResolve({ filter: /^@\/lib\/event-context$/ }, () => ({ path: "ev", namespace: "stub" }));
        b.onResolve({ filter: /^@\/lib\/use-sessions$/ }, () => ({ path: "sess", namespace: "stub" }));
        b.onResolve({ filter: /^@\/lib\/store$/ }, () => ({ path: path.join(__dirname, "store-stub.ts") }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({
          contents: a.path === "ev" ? 'export const useEventId=()=>"event-1";export const useCanEdit=()=>true;export const useIsOwner=()=>window.__script.__owner!==false;export const useCan=()=>window.__script.__owner!==false;export const useEventTimezone=()=>undefined;export const useEventClock=()=>({timezone:undefined,timeFormat:"12h"});' : `import {sessionsFixture} from ${JSON.stringify(path.join(__dirname, "stubs-data.ts"))};export const useSessions=()=>sessionsFixture;`,
          loader: "ts", resolveDir: __dirname,
        }));
        b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind }));
      },
    }],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.__script = JSON.parse(decodeURIComponent(location.hash.slice(1)));</script><script src="bundle.js"></script>');
}, 60_000);
afterAll(async () => { await browser?.close(); });

type Reply = { status?: number; json?: unknown; text?: string; throw?: boolean; hang?: boolean };
async function open(script: Record<string, Reply[]>): Promise<Page> {
  const page = await browser!.newPage();
  await page.clock.install();
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  (page as unknown as { __errors: string[] }).__errors = errors;
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(script))}`);
  await page.getByRole("region", { name: "Report" }).waitFor();
  return page;
}
const h = <T,>(page: Page, expr: string) => page.evaluate(`(${expr})(window.__h)`) as Promise<T>;
const ON = { status: [{ json: { enabled: true } }] };
const consoleErrors = (page: Page) => (page as unknown as { __errors: string[] }).__errors;

describe("AI entry points, mounted", () => {
  describe("availability: why a button is or is not there", () => {
    it("OFF (no key on the server): no AI buttons, one explanation per surface, and no AI request is ever made", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ status: [{ json: { enabled: false } }] });
      await expect(page.getByRole("button", { name: "AI review" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Draft with AI" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /Write summary with AI/ })).toHaveCount(0);
      await expect(page.locator('[data-ai-note="off"]')).toHaveCount(3); // readiness, alerts and report each explain themselves (the import tab explains itself on the Plan page)
      await expect(page.getByText(/needs an Anthropic key set on the server/).first()).toBeVisible();
      expect(await h<unknown[]>(page, "(x)=>x.aiCalls()")).toHaveLength(0);
      expect(await h<number>(page, "(x)=>x.statusCalls()")).toBe(1);
      await page.close();
    }, 30_000);

    it("a failed status check is 'couldn't check', not 'off'; the retry (bounded) brings every button back without a reload", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ status: [{ throw: true }, { status: 500, text: "boom" }, { json: { enabled: true } }] });
      await expect(page.locator('[data-ai-note="unreachable"]').first()).toBeVisible();
      await expect(page.getByText(/Couldn.t check whether the ai review is available/i)).toBeVisible();
      await expect(page.getByRole("button", { name: "AI review" })).toHaveCount(0);
      await page.clock.fastForward(2_100); // first retry: 500
      await page.clock.fastForward(6_100); // second retry: enabled
      await expect(page.getByRole("button", { name: "AI review" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Draft with AI" })).toBeVisible();
      await expect(page.getByRole("button", { name: /Write summary with AI/ })).toBeVisible();
      expect(await h<number>(page, "(x)=>x.statusCalls()")).toBe(3);
      await page.close();
    }, 30_000);

    it("With the server permanently down the checks stop at four, not forever", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ status: [{ throw: true }] });
      await page.clock.runFor(30_000);
      expect(await h<number>(page, "(x)=>x.statusCalls()")).toBe(4); // first try + 3 backoff retries
      await page.clock.runFor(10 * 60_000);
      expect(await h<number>(page, "(x)=>x.statusCalls()")).toBe(4);
      await expect(page.locator('[data-ai-note="unreachable"]').first()).toBeVisible();
      await page.close();
    }, 30_000);

  it("with the server down 'Check again' tries once more on demand and brings the buttons back when it answers", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ status: [{ throw: true }, { throw: true }, { throw: true }, { throw: true }, { json: { enabled: true } }] });
      await page.clock.runFor(30_000);
      expect(await h<number>(page, "(x)=>x.statusCalls()")).toBe(4);
      await page.clock.runFor(3_000); // past the minimum gap between manual checks
      await page.getByRole("region", { name: "Readiness" }).getByRole("button", { name: "Check again" }).click();
      await expect(page.getByRole("button", { name: "AI review" })).toBeVisible();
      expect(await h<number>(page, "(x)=>x.statusCalls()")).toBe(5);
      await page.close();
    }, 30_000);
  });

  describe("owner-only drafting and re-checking an 'off' deployment", () => {
    it("an editor (not the owner) is told drafting is for the owner instead of being offered a button that would only fail", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ ...ON, __owner: false } as never);
      const box = page.getByRole("region", { name: "Alerts" });
      await expect(box.getByRole("button", { name: "Draft with AI" })).toHaveCount(0);
      await expect(box.locator('[data-ai-note="owner-only"]')).toContainText("for the event owner");
      await box.getByLabel("Alert message").fill("Please bring water to stage left");
      expect(await h<unknown[]>(page, "(x)=>x.aiCalls()")).toHaveLength(0); // no draft request, so no 403
      // the owner's other AI features are unaffected
      await expect(page.getByRole("button", { name: "AI review" })).toBeVisible();
      await page.close();
    }, 30_000);

    it("the owner still gets the draft button", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ ...ON });
      await expect(page.getByRole("region", { name: "Alerts" }).getByRole("button", { name: "Draft with AI" })).toBeVisible();
      await page.close();
    }, 30_000);

    it("'off' offers a throttled, read-only 'Check again': a key added later shows up without a reload, and a click burst makes one request", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ status: [{ json: { enabled: false } }, { json: { enabled: true } }] });
      const readiness = page.getByRole("region", { name: "Readiness" });
      await expect(readiness.locator('[data-ai-note="off"]')).toBeVisible();
      await page.clock.runFor(2_500); // past the minimum gap between manual checks
      const again = readiness.getByRole("button", { name: "Check again" });
      await again.dblclick();
      await expect(page.getByRole("button", { name: "AI review" })).toBeVisible();
      expect(await h<number>(page, "(x)=>x.statusCalls()")).toBe(2); // one extra GET; no AI provider request
      expect(await h<unknown[]>(page, "(x)=>x.aiCalls()")).toHaveLength(0);
      await page.close();
    }, 30_000);

    it("a focus event inside the 30 s cooldown does nothing and nothing schedules a later one; a focus after it re-checks", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ status: [{ json: { enabled: false } }, { json: { enabled: true } }] });
      await expect(page.locator('[data-ai-note="off"]').first()).toBeVisible();
      await page.clock.runFor(5_000);
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      await page.clock.runFor(60_000); // a minute passes with no further focus event
      expect(await h<number>(page, "(x)=>x.statusCalls()")).toBe(1); // still only the first check
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      await expect(page.getByRole("button", { name: "AI review" })).toBeVisible(); // a focus AFTER the cooldown re-checks
      expect(await h<number>(page, "(x)=>x.statusCalls()")).toBe(2);
      await page.close();
    }, 30_000);
  });

  describe("pre-show readiness review", () => {
    it("runs only on click, labels the output as AI and fallible, and never touches the cue sheet or the store", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ ...ON, "readiness-review": [{ json: { ok: true, summary: "Looks mostly fine.", findings: [{ severity: "warn", title: "Back-to-back presenter", detail: "Dr Rao speaks twice in a row.", items: [{ order: 1, name: "Welcome" }, { order: 2, name: "Keynote" }] }] } }] });
      const review = page.getByRole("region", { name: "Readiness" });
      expect(await h<unknown[]>(page, "(x)=>x.aiCalls()")).toHaveLength(0); // nothing sent just by being there
      await review.getByRole("button", { name: "AI review" }).click();
      await expect(review.getByText("Back-to-back presenter")).toBeVisible();
      await expect(review.getByText(/AI-generated\. It can miss things or be wrong/)).toBeVisible();
      const calls = await h<{ url: string; method: string; body: { eventId: string; sessionId: string } }[]>(page, "(x)=>x.aiCalls()");
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain("/api/ai/readiness-review");
      expect(calls[0].body).toEqual({ eventId: "event-1", sessionId: "s1" }); // ids only: the server reads the stored cue sheet and strips contacts
      expect(JSON.stringify(calls)).not.toContain("SECRET-PHONE");
      expect(await h<string[]>(page, "(x)=>x.storeCalls()")).toEqual([]);
      expect(consoleErrors(page)).toEqual([]);
      await page.close();
    }, 30_000);

    const FAILURES = [
      ["403 (no access)", { status: 403, json: { ok: false, error: "You don't have access to this event." } }, /don't have access/],
      ["429 (throttled)", { status: 429, json: { ok: false, error: "Too many AI requests. Try again in 30s." } }, /Too many AI requests/],
      ["503 (provider/key problem)", { status: 503, json: { ok: false, error: "AI is not available right now." } }, /AI is not available right now/],
      ["502 (provider failure)", { status: 502, json: { ok: false, error: "The AI request failed. Try again." } }, /AI request failed/],
      ["a malformed body", { status: 200, text: "<html>gateway</html>" }, /Couldn.t run the review/],
      ["a dropped connection", { throw: true }, /Couldn.t reach the server/],
    ] as [string, Reply, RegExp][];
    for (const [name, reply, message] of FAILURES) {
      it(`${name} shows an honest message and leaves everything usable`, async (ctx) => {
        if (skipReason) return ctx.skip();
        const page = await open({ ...ON, "readiness-review": [reply] });
        const review = page.getByRole("region", { name: "Readiness" });
        await review.getByRole("button", { name: "AI review" }).click();
        await expect(review.getByText(message)).toBeVisible();
        await expect(review.getByRole("button", { name: "AI review" })).toBeEnabled();
        expect(await h<string[]>(page, "(x)=>x.storeCalls()")).toEqual([]);
        await page.close();
      }, 30_000);
    }
  });

  describe("alert and broadcast drafting", () => {
    const DRAFT = { json: { ok: true, draft: { type: "warning", title: "Running late", message: "Keynote starts in 10 minutes.", priority: 2, audience: "green-room", acknowledgementRequired: false } } };
    it("drafting fills an EDITABLE message and severity; it never posts, and the draft survives a remount", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ ...ON, "alert-draft": [DRAFT] });
      const box = page.getByRole("region", { name: "Alerts" });
      const input = box.getByLabel("Alert message");
      await input.fill("10 min behind, tell green room");
      await box.getByRole("button", { name: "Draft with AI" }).click();
      await expect(input).toHaveValue("Running late. Keynote starts in 10 minutes.");
      await expect(box.getByRole("button", { name: /warning/i })).toHaveAttribute("aria-pressed", "true");
      const calls = await h<{ url: string; body: { instruction: string; context: { current: string | null; next: string | null } } }[]>(page, "(x)=>x.aiCalls()");
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain("/api/ai/alert-draft");
      expect(calls[0].body.instruction).toBe("10 min behind, tell green room");
      expect(await h<string[]>(page, "(x)=>x.storeCalls()")).toEqual([]); // nothing was posted
      await input.fill("Running late. Keynote starts in 10 minutes. Edited by hand.");
      await page.evaluate("window.__toggleComposer()"); // unmount (a responsive layout switch)
      await expect(box.getByLabel("Alert message")).toHaveCount(0);
      await page.evaluate("window.__toggleComposer()"); // remount
      await expect(box.getByLabel("Alert message")).toHaveValue("Running late. Keynote starts in 10 minutes. Edited by hand.");
      expect(await h<string[]>(page, "(x)=>x.storeCalls()")).toEqual([]);
      await page.close();
    }, 30_000);

    it("a refused or failed draft keeps what the operator typed and posts nothing", async (ctx) => {
      if (skipReason) return ctx.skip();
      for (const reply of [{ status: 429, json: { ok: false, error: "Too many AI requests. Try again in 30s." } }, { status: 403, json: { ok: false, error: "Owner access needed." } }, { text: "nope", status: 200 }, { throw: true }] as Reply[]) {
        const page = await open({ ...ON, "alert-draft": [reply] });
        const box = page.getByRole("region", { name: "Alerts" });
        await box.getByLabel("Alert message").fill("Please bring water to stage left");
        await box.getByRole("button", { name: "Draft with AI" }).click();
        await expect(box.getByLabel("Alert message")).toHaveValue("Please bring water to stage left");
        await expect(box.getByRole("button", { name: "Draft with AI" })).toBeEnabled();
        expect(await h<string[]>(page, "(x)=>x.storeCalls()")).toEqual([]);
        await page.close();
      }
    }, 60_000);

    it("the draft button needs a real instruction and a double click makes one request", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ ...ON, "alert-draft": [{ hang: true }] });
      const box = page.getByRole("region", { name: "Alerts" });
      await expect(box.getByRole("button", { name: "Draft with AI" })).toBeDisabled();
      await box.getByLabel("Alert message").fill("late start");
      await box.getByRole("button", { name: "Draft with AI" }).dblclick();
      expect(await h<unknown[]>(page, "(x)=>x.aiCalls()")).toHaveLength(1);
      await page.close();
    }, 30_000);
  });

  describe("post-show summary", () => {
    it("sends only the figures computed from the actuals (no contact details), shows the result with its limit stated, and writes nothing", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ ...ON, "session-report": [{ json: { ok: true, narrative: { headline: "Ran 4 minutes over", summary: "The keynote ran long.", went_well: ["Welcome was on time"], lost_time: ["Keynote ran 4 min over"], next_time: ["Shorten the keynote slot"] } } }] });
      const report = page.getByRole("region", { name: "Report" });
      await report.getByRole("button", { name: "Write summary with AI" }).click();
      await expect(report.getByText("Ran 4 minutes over")).toBeVisible();
      await expect(report.getByText(/describes what the numbers show, not why it happened/)).toBeVisible();
      const [call] = await h<{ url: string; body: { sessions: { label: string; items: { name: string; plannedMinutes: number; actualMinutes: number | null; exception: string }[] }[] } }[]>(page, "(x)=>x.aiCalls()");
      expect(call.url).toContain("/api/ai/session-report");
      expect(call.body.sessions[0].label).toBe("Day 1 • Morning");
      expect(call.body.sessions[0].items.map((i) => [i.name, i.plannedMinutes, i.actualMinutes])).toEqual([["Welcome", 10, 12], ["Keynote", 30, 34]]);
      expect(JSON.stringify(call)).not.toContain("SECRET-PHONE");
      expect(await h<string[]>(page, "(x)=>x.storeCalls()")).toEqual([]);
      await page.close();
    }, 30_000);

    it("a failed summary keeps the button and says so", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ ...ON, "session-report": [{ status: 502, json: { ok: false, error: "The AI request failed. Try again." } }] });
      const report = page.getByRole("region", { name: "Report" });
      await report.getByRole("button", { name: "Write summary with AI" }).click();
      await expect(report.getByText(/AI request failed/)).toBeVisible();
      await expect(report.getByRole("button", { name: "Write summary with AI" })).toBeEnabled();
      await page.close();
    }, 30_000);
  });

  describe("document import (AI)", () => {
    const PROPOSAL = { json: { ok: true, sessions: [{ id: "day-1-ai", sheet_name: "", event_name: "", day_label: "Day 1", session_label: "AI", sort_order: 0 }], partitions: [], programs: [
      { sort_order: 1, session_id: "day-1-ai", section_label: null, partition_id: null, type: "item", name: "Welcome", description: null, presenter: null, presenter_requirement: null, presenter_contact: null, duration: 10, start_time: null, end_time: null, audio_mics: false, audio_track: false, video_sidescreen: "none", backdrop: false, video_ppt_needed: false, hall_lights: null, stage_lights: null, camera_angle: null, props: null, curtains: null, remarks: null, status: "confirmed", color_tag: null },
      { sort_order: 2, session_id: "day-1-ai", section_label: null, partition_id: null, type: "item", name: "Dropped by human", description: null, presenter: null, presenter_requirement: null, presenter_contact: null, duration: 5, start_time: null, end_time: null, audio_mics: false, audio_track: false, video_sidescreen: "none", backdrop: false, video_ppt_needed: false, hall_lights: null, stage_lights: null, camera_angle: null, props: null, curtains: null, remarks: null, status: "confirmed", color_tag: null },
    ], warnings: [], errors: [] } };
    it("reading a document only PROPOSES rows: nothing is saved until a person reviews, removes a row and confirms, and then only the kept rows are sent", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ ...ON, "cue-sheet-import": [PROPOSAL], "cue-sheet-import/commit": [{ json: { ok: true, sessionsWritten: 1, programsWritten: 1, sessionIds: { "day-1-ai": "day-1-ai" } } }] });
      const panel = page.getByRole("region", { name: "Import" });
      await panel.locator("textarea:visible").fill("9:00 Welcome (10 min)\n9:10 Dropped by human");
      await panel.getByRole("button", { name: /Read|Propose|Review/ }).first().click();
      await expect(panel.getByText("Dropped by human")).toBeVisible();
      const calls = await h<{ url: string }[]>(page, "(x)=>x.aiCalls()");
      expect(calls.map((c) => c.url.replace(/^.*\/api\/ai\//, ""))).toEqual(["cue-sheet-import"]); // the proposal request only: no commit yet
      await panel.getByRole("button", { name: /Remove/ }).last().click();
      await panel.getByRole("button", { name: /Confirm|Import/ }).last().click();
      await expect.poll(() => h<unknown[]>(page, "(x)=>x.done()").then((d) => d.length)).toBe(1);
      const all = await h<{ url: string; body: { sheet?: { programs: { name: string }[] } } }[]>(page, "(x)=>x.aiCalls()");
      const commit = all.find((c) => c.url.includes("/commit"));
      expect(commit?.body.sheet?.programs.map((p) => p.name)).toEqual(["Welcome"]);
      await page.close();
    }, 30_000);

    it("a provider failure on reading shows the error and saves nothing", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ ...ON, "cue-sheet-import": [{ status: 502, json: { ok: false, error: "The AI request failed. Try again." } }] });
      const panel = page.getByRole("region", { name: "Import" });
      await panel.locator("textarea:visible").fill("anything");
      await panel.getByRole("button", { name: /Read|Propose|Review/ }).first().click();
      await expect(panel.getByText(/AI request failed/)).toBeVisible();
      expect((await h<{ url: string }[]>(page, "(x)=>x.aiCalls()")).some((c) => c.url.includes("/commit"))).toBe(false);
      await page.close();
    }, 30_000);
  });
});
