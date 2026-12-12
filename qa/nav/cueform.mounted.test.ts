// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__cue) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { DEFAULT_CONFIG } from "@/lib/form-config";

vi.setConfig({ testTimeout: 60_000 });
// Settings 05, part C: the REAL Add/Edit cue form (ProgramForm) against a scripted event read and cue save routes. It proves the form's dependency on the saved definition: a missing/unreadable definition is never the standard
// form, saved labels/groups/required show in Add AND Edit with the stable keys and existing values unchanged, requiredness has explicit semantics, reference pickers use this event's lists. Component-transport proof only.
STUBS["next/navigation"] = `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/operator/cue-sheet';export const useSearchParams=()=>new URLSearchParams();`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-cueform.tsx", path.join(__dirname, "cueform-fixture.ts")); ({ browser, skipReason } = prepared); }, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const def = (patch: Record<string, Record<string, unknown>> = {}) => ({ eventName: "Spring Gala", definitionVersion: 2, definitionRevision: "r2", fields: DEFAULT_CONFIG.map((f) => ({ ...f, ...(patch[f.key] ?? {}) })) });
async function open(cfg: Record<string, unknown> = {}, settle = true): Promise<Page> {
  const p = await browser!.newPage({ viewport: { width: 900, height: 1200 } });
  p.on("pageerror", (e) => console.warn("[cueform pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify(cfg))}`);
  if (settle) await p.locator("[data-cue-definition], form button[type=submit]").first().waitFor();
  if (settle) await p.waitForFunction(() => document.querySelector("[data-cue-definition=loading]") === null, undefined, { timeout: 12_000 });
  return p;
}
const C = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__cue[f](...args), [fn, a] as [string, any[]]);
const submit = (p: Page) => p.locator("form button[type=submit]");
const expandDetails = async (p: Page) => { const d = p.getByRole("button", { name: /^Details/ }); if (await d.count()) await d.click(); };

describe("the Add/Edit cue form reads this event's saved definition", () => {
  it("is skipped, loudly, when no browser can launch", () => { if (skipReason) console.warn(`[cueform mounted SKIPPED] ${skipReason}`); expect(true).toBe(true); });

  it("the standard fields (an explicit null) show the standard form and Add is enabled", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open();
    await expect(p.getByLabel("Cue name")).toBeVisible();
    await expect(submit(p)).toBeEnabled();
    await p.close();
  });
  for (const mode of ["error", "denied", "malformed", "no-config", "wrong-id", "invalid", "hang"]) {
    it(`a definition read answered '${mode}' is NOT the standard form: a reason, Try again, and Add is off`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ getMode: mode, edit: true }, false);
      await expect(p.locator("[data-cue-definition=unavailable]")).toBeVisible({ timeout: 14_000 });
      await expect(p.locator("[data-cue-definition=unavailable]")).toContainText("not the same as the standard fields");
      await expect(p.getByLabel("Cue name")).toHaveCount(0);
      await expect(submit(p)).toBeDisabled();
      expect(await C(p, "saves")).toEqual([]);
      await p.close();
    });
  }
  it("Try again re-reads once the definition is readable; an Edit form's existing values are still there (never reset to defaults)", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ getMode: "error", edit: true, form_config: def({ presenter: { label: "Speaker" } }) }, false);
    await expect(p.locator("[data-cue-definition=unavailable]")).toBeVisible();
    await C(p, "mode", "getMode", "ok");
    await p.getByRole("button", { name: "Try again" }).click();
    await expect(p.getByLabel("Cue name")).toHaveValue("Keynote");
    await expandDetails(p);
    await expect(p.getByLabel("Speaker")).toHaveValue("Asha");
    await expect(submit(p)).toBeEnabled();
    await p.close();
  });
  it("renamed, regrouped and required fields show in the Add form; the stable keys are what is sent", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ form_config: def({ presenter: { label: "Speaker", required: true }, props: { label: "Staging props" }, remarks: { group: "Production", label: "Notes for crew" } }) });
    await expect(p.getByLabel("Speaker")).toBeVisible(); // required => cue essentials, not hidden under Details
    await expandDetails(p);
    await p.getByLabel("Cue name").fill("Opening");
    await p.getByLabel("Speaker").fill("Asha");
    await submit(p).click();
    await expect.poll(async () => (await C(p, "saves") as any[]).length).toBe(1);
    const body = (await C(p, "saves") as any[])[0].body;
    expect(body).toMatchObject({ name: "Opening", presenter: "Asha", eventId: "event-1" });
    expect(Object.keys(body)).not.toContain("Speaker");
    await p.close();
  });
  it("Edit keeps existing cue values under the new labels", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ edit: true, form_config: def({ presenter: { label: "Speaker" }, presenterContact: { label: "Phone or email" } }) });
    await expandDetails(p);
    await expect(p.getByLabel("Speaker")).toHaveValue("Asha");
    await expect(p.getByLabel("Phone or email")).toHaveValue("asha@example.test");
    await p.close();
  });
  it("a required optional text field blocks Add with its own message; filling it lets the cue go", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ form_config: def({ presenter: { required: true } }) });
    await p.getByLabel("Cue name").fill("Opening");
    await submit(p).click();
    await expect(p.getByRole("alert").filter({ hasText: "Presenter is required" }).first()).toBeVisible();
    expect(await C(p, "saves")).toEqual([]);
    await p.getByLabel("Presenter").fill("Asha");
    await submit(p).click();
    await expect.poll(async () => (await C(p, "saves") as any[]).length).toBe(1);
    await p.close();
  });
  it("false and zero are answers: a required yes/no and a required duration do not block", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ form_config: def({ audioMics: { required: true }, duration: { required: true } }) });
    await p.getByLabel("Cue name").fill("Opening");
    await submit(p).click();
    await expect.poll(async () => (await C(p, "saves") as any[]).length).toBe(1);
    expect((await C(p, "saves") as any[])[0].body).toMatchObject({ audioMics: false, duration: 0 });
    await p.close();
  });
  it("a hidden required field does not make submission impossible", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ form_config: def({ cameraAngle: { required: true, group: "Production", visibleIf: { field: "videoSidescreen", equals: "live_feed" } } }) });
    await p.getByLabel("Cue name").fill("Opening");
    await submit(p).click();
    await expect.poll(async () => (await C(p, "saves") as any[]).length).toBe(1);
    await p.close();
  });
  it("the server's required-field refusal lands on the field with the form-level explanation, and the typed values stay", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({ saveMode: "server-required" });
    await p.getByLabel("Cue name").fill("Opening");
    await submit(p).click();
    await expect(p.getByRole("alert").first()).toContainText("Presenter");
    await expect(p.getByLabel("Cue name")).toHaveValue("Opening");
    await p.close();
  });
  for (const [mode, text] of [["unreadable", /couldn’t read this event’s form fields just now/], ["invalid-def", /saved form fields aren’t valid/]] as const) {
    it(`R1: a server refusal '${mode}' (nothing was written) keeps every typed value, explains itself, is sent once, and offers a read-only re-check that cannot overwrite what is typed`, async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: mode, form_config: def({ presenter: { label: "Speaker" } }) });
      await p.getByLabel("Cue name").fill("Opening");
      await expandDetails(p);
      await p.getByLabel("Speaker").fill("Asha");
      await submit(p).click();
      await expect(p.getByRole("alert").first()).toContainText(text);
      await expect(p.getByLabel("Cue name")).toHaveValue("Opening");
      await expect(p.getByLabel("Speaker")).toHaveValue("Asha");
      await expect(p.getByText("may or may not have saved")).toHaveCount(0); // a refusal before any write is not an unknown outcome
      await p.waitForTimeout(300);
      expect((await C(p, "saves") as any[]).length).toBe(1);
      const gets = (await C(p, "requests") as any[]).filter((r) => r.method === "GET").length;
      await p.getByRole("button", { name: "Check the form fields again" }).click();
      await expect.poll(async () => (await C(p, "requests") as any[]).filter((r) => r.method === "GET").length).toBe(gets + 1);
      await expect(p.getByLabel("Cue name")).toHaveValue("Opening");
      await expect(p.getByLabel("Speaker")).toHaveValue("Asha");
      expect((await C(p, "saves") as any[]).length).toBe(1); // checking again never resends the cue
      await p.close();
    });
  }
  it("reference pickers list this event's real shows, sections of the chosen show, and auditoriums", async (ctx) => {
    if (SKIP(ctx)) return;
    const p = await open({});
    const optionsOf = async (name: RegExp) => { await p.getByRole("button", { name }).click(); const t = await p.getByRole("option").allInnerTexts(); await p.keyboard.press("Escape"); return t.map((x) => x.trim()); };
    expect(await optionsOf(/^Session:/)).toEqual(["Day 1 • Morning", "Day 2 • Evening"]);
    expect(await optionsOf(/^Section:/)).toEqual(["No section", "Opening block"]);
    await p.getByRole("button", { name: /^Session:/ }).click(); await p.getByRole("option", { name: "Day 2 • Evening" }).click();
    expect(await optionsOf(/^Section:/)).toEqual(["No section"]); // sections are the chosen show's own
    expect(await optionsOf(/^Auditorium:/)).toEqual(["No auditorium", "Main Hall", "Annex"]);
    await p.getByLabel("Cue name").fill("x");
    await p.close();
  });
});
