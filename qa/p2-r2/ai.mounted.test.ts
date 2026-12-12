// @vitest-environment node
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 40_000 });
// KF-330/331/332 in the real screens over a synthetic transport (no model, no key). Human confirmation, provenance, uncertainty, rule authority and permission to write are what is checked.
const SHOTS = process.env.R2_SHOTS_DIR ?? "";
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare(path.join(__dirname, "entry-ai.tsx"), path.join(__dirname, "ai-fixture.ts")); browser = prepared.browser; skipReason = prepared.skipReason; }, 120_000);
afterAll(async () => { await prepared?.close().catch(() => {}); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const open = async (cfg: Record<string, unknown> = {}, size = { width: 1024, height: 900 }): Promise<Page> => { const page = await browser!.newPage({ viewport: size }); page.on("pageerror", (e) => console.warn("[ai pageerror]", String(e).slice(0, 200))); await page.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`); return page; };
const log = (p: Page) => p.evaluate(() => (window as unknown as { __h: { log(): { url: string; method: string; body: Record<string, string> }[] } }).__h.log());
const shot = async (p: Page, n: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, `${n}.png`) }); };

describe("KF-330 brief facts: reviewable, uncertain, human-confirmed", () => {
  it("shows each fact with its exact words and span and its uncertainty, lists what the brief does not say, keeps non-event facts review-only, and saves ONLY ticked event details with the value the person corrected", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.locator("[data-brief-facts] summary").click();
    await page.getByLabel("Event brief").fill("Summit 2027 will take place at the Grand Hall. The keynote starts at 09:30.");
    await page.getByRole("button", { name: "Find facts" }).click();
    const venue = page.locator('[data-fact="venue"]');
    await expect(venue).toHaveAttribute("data-uncertain", "true");
    await expect(venue).toContainText("UNCERTAIN");
    await expect(venue).toContainText("“at the Grand Hall”");
    await expect(page.locator('[data-fact="startTime"]')).toContainText("Kept for review only");
    await expect(page.locator("[data-missing]")).toContainText("does not say: date");
    expect((await log(page)).filter((c) => c.method === "PATCH")).toHaveLength(0); // nothing saved by reading
    await expect(page.getByRole("button", { name: "Save the ticked event details" })).toBeDisabled();
    await page.getByLabel("Use eventName").check();
    await page.getByLabel("Use venue").check();
    await page.getByLabel("Value for venue").fill("Grand Hall (main)"); // the person's correction
    await page.getByRole("button", { name: "Save the ticked event details" }).click();
    await expect.poll(async () => (await log(page)).filter((c) => c.method === "PATCH").length).toBe(1);
    const patch = (await log(page)).find((c) => c.method === "PATCH")!;
    expect(patch.body).toEqual({ name: "Summit 2027", venue: "Grand Hall (main)" }); // no date, no startTime: not ticked / not an event detail
    await shot(page, "r2-ai-brief-1024x900");
  });
  it("an AI failure is said, and nothing is changed", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({ fail: true });
    await page.locator("[data-brief-facts] summary").click();
    await page.getByLabel("Event brief").fill("x");
    await page.getByRole("button", { name: "Find facts" }).click();
    await expect(page.getByRole("alert").first()).toContainText("didn't answer");
    expect((await log(page)).filter((c) => c.method === "PATCH")).toHaveLength(0);
  });
});

describe("KF-331 mapping help: proposals only", () => {
  it("shows confidence, review flags and the field-level diff; accepting is the person's own tick; the panel imports nothing", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.locator("[data-mapping-help] summary").click();
    await page.getByLabel("Header row and a few rows").fill("Start, Title, Phone\n9:00, Welcome, +1 555 0100\n9:05, Keynote, +1 555 0101");
    await page.getByRole("button", { name: "Suggest a mapping" }).click();
    const t = page.locator('[data-needs-review="true"]');
    await expect(t).toContainText("NEEDS REVIEW");
    await expect(page.locator("[data-mapping-answer]")).toContainText("First rows would become: 9:00 | 9:05");
    await expect(page.locator("[data-mapping-answer]")).toContainText("Not mapped: Phone");
    await expect(page.locator("[data-accepted-summary]")).toContainText("Nothing is applied");
    await page.getByLabel("Accept Start").check();
    await expect(page.locator("[data-accepted-summary]")).toContainText("Start → startTime");
    const sent = (await log(page)).find((c) => c.url.includes("sheet-mapping"))!;
    expect(JSON.stringify(sent.body)).toContain("Welcome");
    expect(sent.method).toBe("POST");
    expect((await log(page)).filter((c) => !c.url.includes("/api/ai/") ).length).toBe(0); // no import, no event write
  });
});

describe("KF-332 the rules decide; the model explains", () => {
  it("rule findings come first and are labelled as the rules'; the AI's words are marked as wording; an explanation that was rejected leaves the finding unexplained; suggestions are kept apart", async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open();
    await page.getByRole("button", { name: "AI review" }).click();
    const r = page.locator("[data-rule-findings]");
    await expect(r).toContainText("Found by the rules");
    await expect(page.locator('[data-rule-finding="rule:no-duration"] [data-explanation]')).toContainText("(AI wording; the rule decided this)");
    await expect(page.locator('[data-rule-finding="rule:needs-presenter"] [data-explanation]')).toHaveCount(0);
    await expect(page.locator("[data-ai-review]")).toContainText("AI suggestions (not rules)");
    await shot(page, "r2-ai-review-1024x900");
  });
  it("when the AI part fails the rules are still shown", async (ctx) => {
    if (SKIP(ctx)) return;
    const p2 = await open({ fail: true });
    await p2.getByRole("button", { name: "AI review" }).click();
    await expect(p2.locator("[data-rule-findings]")).toContainText("1 cue has no duration");
    await expect(p2.locator("[data-ai-review]")).toContainText("The AI part couldn't run");
  });
  for (const [w, h] of [[390, 844], [1024, 600], [1200, 750]] as const) it(`layout at ${w}x${h}, 200% text`, async (ctx) => {
    if (SKIP(ctx)) return;
    const page = await open({}, { width: w, height: h });
    await page.locator("[data-brief-facts] summary").click();
    await page.getByLabel("Event brief").fill("x");
    await page.getByRole("button", { name: "Find facts" }).click();
    await page.locator("[data-fact]").first().waitFor();
    await page.getByRole("button", { name: "AI review" }).click();
    await page.locator("[data-ai-review]").waitFor();
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
});
