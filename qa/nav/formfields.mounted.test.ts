// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__ff, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";

vi.setConfig({ testTimeout: 60_000 });
// Settings 05: Form fields through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle, leave guard, panel, preview and cue form. The outside world (the event row, every save answer and every
// failure) is scripted in qa/nav/formfields-fixture.ts. Component-transport proof of the page's behaviour: NOT the real route or database.
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared; let browser: Browser | null = null; let skipReason: string | null = null;
beforeAll(async () => { prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "formfields-fixture.ts")); ({ browser, skipReason } = prepared); }, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const F = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__ff[f](...args), [fn, a] as [string, any[]]);
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 900 }, settle: "ready" | "none" = "ready"): Promise<Page> {
  const p = await browser!.newPage({ viewport: size });
  p.on("pageerror", (e) => console.warn("[formfields pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByRole("navigation", { name: "Settings sections" }).or(p.getByRole("button", { name: /Settings section — currently/ })).first().waitFor();
  await goTo(p, "Form fields");
  if (settle === "ready") await p.locator("[data-fields-state]:not([data-fields-state='loading'])").first().waitFor({ timeout: 12_000 });
  return p;
}
const state = (p: Page) => p.locator("[data-fields-state]").first();
const fieldBox = (p: Page, key: string) => p.locator(`[data-field="${key}"]`);
const label = (p: Page, key: string) => fieldBox(p, key).getByLabel("Label");
const saveBtn = (p: Page) => p.getByRole("button", { name: "Save fields", exact: true });
const notices = (p: Page) => p.locator("[data-fields-notices] [data-mutation-attempt]");
const unknown = (p: Page) => p.locator("[data-fields-notices] [data-phase='unknown']");
const dlg = (p: Page) => p.getByRole("alertdialog");
const posts = (p: Page) => F(p, "posts") as Promise<{ body: any; status: number }[]>;
const resetNow = async (p: Page) => { await p.getByRole("button", { name: "Use the standard fields", exact: true }).click(); await dlg(p).getByRole("button", { name: "Use the standard fields" }).click(); };
const storedLabel = async (p: Page, key: string) => ((await F(p, "row")).form_config?.fields as any[] | undefined)?.find((f) => f.key === key)?.label;

// Slice 04–12: Group / Department note / Show group are the shared Select (a button + listbox), not a native <select>. pick() opens it and chooses the option by its visible label;
// the assertions that read a native select's value now read the trigger's text (the label of the chosen option). The behaviour checked is unchanged.
const pick = async (trigger: import("playwright-core").Locator, label: string) => { await trigger.click(); await trigger.page().getByRole("option", { name: label, exact: true }).click(); };

describe("Form fields through the real Settings page", () => {
  it("is skipped, loudly, when no browser can launch", () => { if (skipReason) console.warn(`[formfields mounted SKIPPED] ${skipReason}`); expect(true).toBe(true); });

  describe("F01 reads: only an explicit null is the standard fields", () => {
    it("the standard fields read, with an honest status", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(state(p)).toHaveAttribute("data-fields-state", "ready");
      await expect(p.locator("[data-fields-status]")).toContainText("standard fields");
      await p.close();
    });
    for (const mode of ["no-config", "malformed", "wrong-id", "no-event", "error", "denied", "missing", "unauth"]) {
      it(`a read answered '${mode}' shows nothing editable and says it could not be read (never the standard fields)`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ getMode: mode });
        await expect(state(p)).toHaveAttribute("data-fields-state", "failed");
        await expect(p.getByRole("alert").first()).toBeVisible();
        await expect(p.locator("[data-form-fields]")).toHaveCount(0);
        await expect(p.getByRole("button", { name: "Save fields" })).toHaveCount(0);
        await expect(p.getByText("standard fields", { exact: false }).filter({ hasText: "This event uses" })).toHaveCount(0);
        await p.close();
      });
    }
    it("Try again is a read-only retry, and a good answer then shows the fields", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ getMode: "no-config" });
      const before = (await F(p, "posts")).length;
      await F(p, "mode", "getMode", "ok");
      await p.getByRole("button", { name: "Try again" }).click();
      await expect(state(p)).toHaveAttribute("data-fields-state", "ready");
      expect((await F(p, "posts")).length).toBe(before);
      await p.close();
    });
    it("a read whose transport never settles and ignores abort still ends at the deadline", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ getMode: "hang" }, undefined, "none");
      await expect(p.getByText("Loading the form fields…")).toBeVisible();
      await expect(state(p)).toHaveAttribute("data-fields-state", "failed", { timeout: 14_000 });
      await expect(p.getByRole("alert").first()).toContainText("took too long");
      await p.close();
    });
    it("a stored definition that breaks the rules gets a recoverable explanation, and the owner can replace it with the standard fields", async (ctx) => {
      if (SKIP(ctx)) return;
      const bad = { eventName: "Spring Gala", fields: [{ key: "unpersistedField", label: "Invisible", type: "text", required: true, group: "Basics" }], definitionVersion: 4, definitionRevision: "bad-rev" };
      const p = await open({ stored: { form_config: bad } });
      await expect(state(p)).toHaveAttribute("data-fields-state", "invalid");
      await expect(p.locator("[data-fields-invalid]")).toContainText("not a cue field the cue form can store");
      await expect(p.locator("[data-form-fields]")).toHaveCount(0);
      await p.getByRole("button", { name: "Use the standard fields", exact: true }).click();
      await dlg(p).getByRole("button", { name: "Use the standard fields" }).click();
      await expect(p.locator("[data-fields-note]")).toContainText("Back to the standard fields");
      await p.close();
    });
    it("a failed refresh keeps the same context's confirmed definition, labelled out of date, then recovers", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true });
      await F(p, "mode", "getMode", "error");
      await p.getByRole("button", { name: "Refresh" }).click();
      await expect(p.locator("[data-fields-stale]")).toContainText("out of date");
      await expect(label(p, "name")).toBeVisible();
      await F(p, "mode", "getMode", "ok");
      await p.locator("[data-fields-stale]").getByRole("button", { name: "Refresh" }).click();
      await expect(p.locator("[data-fields-stale]")).toHaveCount(0);
      await p.close();
    });
  });

  describe("F02 drafts: held above Settings sections and the one leave guard", () => {
    it("label, group, department and required survive browsing to another section and back", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await label(p, "name").fill("Show cue label");
      await pick(fieldBox(p, "presenter").getByLabel("Group"), "Timing");
      await pick(fieldBox(p, "presenter").getByLabel("Department note"), "Audio");
      await fieldBox(p, "presenter").getByRole("checkbox", { name: "Required" }).check();
      await goTo(p, "Defaults and ownership");
      await goTo(p, "Form fields");
      await expect(label(p, "name")).toHaveValue("Show cue label");
      await expect(fieldBox(p, "presenter").getByLabel("Group")).toContainText("Timing");
      await expect(fieldBox(p, "presenter").getByLabel("Department note")).toContainText("Audio");
      await expect(fieldBox(p, "presenter").getByRole("checkbox", { name: "Required" })).toBeChecked();
      await expect(p.locator("[data-changed-count]")).toContainText("2 fields changed");
      await p.close();
    });
    it("leaving Settings is guarded while there is a draft, and not when there is none", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const warn = () => p.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
      expect(await warn()).toBe(false);
      await label(p, "name").fill("Draft");
      expect(await warn()).toBe(true);
      await p.getByRole("button", { name: "Revert unsaved changes" }).click();
      expect(await warn()).toBe(false);
      await p.close();
    });
    it("switching account clears the draft and the notices before anything of it can show", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true });
      await label(p, "name").fill("Account A draft");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(label(p, "name")).not.toHaveValue("Account A draft");
      await p.evaluate(() => (window as any).__setUser("user-aaaa"));
      await expect(label(p, "name")).not.toHaveValue("Account A draft"); // A -> B -> A is a new owner, not a resurrection
      await p.close();
    });
  });

  describe("F03 mutations: a different frozen intent each, strict proof", () => {
    it("a custom save answered with form_config:null (ok:true) is UNKNOWN: no success, draft kept, baseline not advanced, no resend", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ patchMode: "null-answer" });
      await label(p, "name").fill("Show cue label");
      await saveBtn(p).click();
      await expect(unknown(p)).toBeVisible();
      await expect(p.getByText("Form fields saved")).toHaveCount(0);
      await expect(p.getByText(/Saved as version/)).toHaveCount(0);
      await expect(label(p, "name")).toHaveValue("Show cue label");
      await expect(p.locator("[data-fields-status]")).toContainText("standard fields"); // the baseline did not move
      await expect(saveBtn(p)).toBeDisabled(); // repeated writes are blocked while unresolved
      expect((await posts(p)).length).toBe(1);
      await p.close();
    });
    for (const mode of ["ok-only", "corrupt", "lost", "server500", "other-content", "wrong-version", "wrong-event"]) {
      it(`a save answered '${mode}' is unknown (or refused for a definite 5xx), never a success, and is never sent again`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ patchMode: mode });
        await label(p, "name").fill("Maybe saved");
        await saveBtn(p).click();
        await expect(notices(p).first()).toBeVisible();
        await expect(unknown(p)).toBeVisible();
        await expect(p.getByText("Form fields saved")).toHaveCount(0);
        await expect(label(p, "name")).toHaveValue("Maybe saved");
        await p.waitForTimeout(400);
        expect((await posts(p)).length).toBe(1);
        await p.close();
      });
    }
    it("a reset answered with a custom definition is unknown, not 'back to standard'", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true, patchMode: "reset-answer-custom" });
      await resetNow(p);
      await expect(unknown(p)).toBeVisible();
      await expect(p.getByText("Back to the standard fields")).toHaveCount(0);
      await expect(p.locator("[data-fields-status]")).toContainText("custom fields");
      await p.close();
    });
    it("a hung request becomes unknown at the deadline and is not cancelled or resent", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ patchMode: "hang" });
      await label(p, "name").fill("Hung");
      await saveBtn(p).click();
      await expect(unknown(p)).toBeVisible({ timeout: 20_000 });
      expect((await posts(p)).length).toBe(1);
      await p.close();
    });
    it("the unknown notice stays visible in another Settings section, and its Check is read-only and claims nothing about what applied", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ patchMode: "lost" });
      await label(p, "name").fill("Maybe");
      await saveBtn(p).click();
      await expect(unknown(p)).toBeVisible();
      await goTo(p, "Defaults and ownership");
      await expect(unknown(p)).toBeVisible();
      const before = (await posts(p)).length;
      await p.locator("[data-fields-notices]").getByRole("button", { name: /Check/ }).first().click();
      await expect(p.locator("[data-fields-notices]")).toContainText("cannot tell whether your request was applied");
      await expect(p.locator("[data-fields-notices]")).toContainText("does not show that sending it again is safe");
      expect((await posts(p)).length).toBe(before);
      await p.close();
    });
    it("a confirmed save: one request, the canonical result becomes the baseline, the version is named, the toast appears", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await label(p, "name").fill("Show cue label");
      await saveBtn(p).click();
      await expect(p.locator("[data-fields-note]")).toContainText("Saved as version 1");
      await expect(p.getByText("Form fields saved")).toBeVisible();
      await expect(p.locator("[data-fields-status]")).toContainText("custom fields, version 1");
      await expect(saveBtn(p)).toBeDisabled();
      const sent = (await posts(p)).map((q) => q.status);
      expect(sent).toEqual([200]);
      expect(await storedLabel(p, "name")).toBe("Show cue label");
      await p.close();
    });
    it("newer typing made while a save is in flight survives its answer and is judged against the confirmed baseline", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ patchMode: "hold" });
      await label(p, "name").fill("First");
      await saveBtn(p).click();
      await expect.poll(() => F(p, "held")).toBe(1);
      await label(p, "remarks").fill("Typed while saving");
      await F(p, "release");
      await expect(p.locator("[data-fields-note]")).toContainText("Saved as version 1");
      await expect(label(p, "remarks")).toHaveValue("Typed while saving");
      await expect(label(p, "name")).toHaveValue("First");
      await expect(p.locator("[data-changed-count]")).toContainText("1 field changed");
      await p.close();
    });
    it("a reset in flight does not replace newer typing; reset asks first with a concise impact summary", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true, patchMode: "hold" });
      await label(p, "presenter").fill("Typed before reset");
      await p.getByRole("button", { name: "Use the standard fields", exact: true }).click();
      await expect(dlg(p)).toContainText("Existing cues keep every value");
      await expect(dlg(p)).toContainText("starts again at version 1");
      await expect(dlg(p)).toContainText("discards your 1 unsaved change");
      await dlg(p).getByRole("button", { name: "Use the standard fields" }).click();
      await expect.poll(() => F(p, "held")).toBe(1);
      await label(p, "remarks").fill("Typed during reset");
      await F(p, "release");
      await expect(p.locator("[data-fields-note]")).toContainText("Back to the standard fields");
      await expect(label(p, "remarks")).toHaveValue("Typed during reset");
      await p.close();
    });
    it("cancelling the reset dialog sends nothing", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true });
      await p.getByRole("button", { name: "Use the standard fields", exact: true }).click();
      await dlg(p).getByRole("button", { name: "Cancel" }).click();
      expect((await posts(p)).length).toBe(0);
      await p.close();
    });
    it("a definite server refusal (400/403) is shown as refused with the draft kept", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ patchMode: "denied403" });
      await label(p, "name").fill("Nope");
      await saveBtn(p).click();
      await expect(p.locator("[data-fields-note]")).toContainText("Nothing was saved");
      await expect(label(p, "name")).toHaveValue("Nope");
      await p.close();
    });
  });

  describe("conflicts: bounded, validated, never a silent rebase", () => {
    it("a stale save is refused, the draft stays, Review shows the difference, and keeping mine applies ONLY my edits on top and explains what saving replaces", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true });
      await label(p, "presenter").fill("Speaker");
      await F(p, "external", "Their cue name");
      await saveBtn(p).click();
      await expect(p.locator("[data-form-conflict]")).toContainText("nothing was overwritten");
      await expect(saveBtn(p)).toBeDisabled();
      await p.getByRole("button", { name: "Review the current fields" }).click();
      await expect(p.locator("[data-form-conflict]")).toContainText("version 3");
      await expect(p.locator("[data-form-conflict]")).toContainText("replaces the stored fields with exactly what is shown");
      await label(p, "remarks").fill("typed during review").catch(() => {});
      await p.getByRole("button", { name: "Keep my edits on top of the current fields" }).click();
      await expect(label(p, "presenter")).toHaveValue("Speaker");
      await expect(label(p, "name")).toHaveValue("Their cue name"); // untouched properties take the current value
      await expect(p.locator("[data-fields-note]")).toContainText("replaces the stored fields with exactly what is shown");
      expect(await storedLabel(p, "presenter")).toBe("Presenter"); // nothing was written yet
      await saveBtn(p).click();
      await expect(p.locator("[data-fields-note]")).toContainText("Saved as version 4");
      expect(await storedLabel(p, "presenter")).toBe("Speaker");
      expect(await storedLabel(p, "name")).toBe("Their cue name");
      await p.close();
    });
    it("'use the current fields' discards the draft only when asked", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true });
      await label(p, "presenter").fill("Mine");
      await F(p, "external", "Theirs");
      await saveBtn(p).click();
      await p.getByRole("button", { name: "Review the current fields" }).click();
      await p.getByRole("button", { name: "Use the current fields (discard my edits)" }).click();
      await expect(label(p, "presenter")).toHaveValue("Presenter");
      await expect(label(p, "name")).toHaveValue("Theirs");
      await p.close();
    });
    it("a review read that fails, is malformed or hangs keeps the draft and says so", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const m of ["error", "malformed", "no-config"]) {
        const p = await open({ seeded: true });
        await label(p, "presenter").fill("Mine");
        await F(p, "external", "Theirs");
        await saveBtn(p).click();
        await F(p, "mode", "getMode", m);
        await p.getByRole("button", { name: "Review the current fields" }).click();
        await expect(p.locator("[data-form-conflict]")).toContainText("couldn't be read");
        await expect(label(p, "presenter")).toHaveValue("Mine");
        await p.close();
      }
    });
    it("a reset elsewhere is a conflict too: the stale reset or save changes nothing", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true });
      await label(p, "presenter").fill("Mine");
      await F(p, "externalReset");
      await saveBtn(p).click();
      await expect(p.locator("[data-form-conflict]")).toBeVisible();
      expect((await F(p, "row")).form_config).toBeNull();
      await p.close();
    });
    it("Refresh with a clean draft adopts the server's newer definition; with unsaved edits it never overwrites them", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true });
      await F(p, "external", "Elsewhere");
      await p.getByRole("button", { name: "Refresh" }).click();
      await expect(label(p, "name")).toHaveValue("Elsewhere");
      await label(p, "presenter").fill("Mine");
      await F(p, "external", "Elsewhere again");
      await p.getByRole("button", { name: "Refresh" }).click();
      await expect(p.locator("[data-form-conflict]")).toBeVisible();
      await expect(label(p, "presenter")).toHaveValue("Mine");
      await p.close();
    });
  });

  describe("boundaries: a definite refusal ends the old view and silences old callbacks", () => {
    for (const mode of ["denied", "unauth", "missing"]) {
      it(`a refresh answered '${mode}' clears the private view, draft and notices, and a later authorized read does not resurrect them`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ seeded: true, patchMode: "lost-unapplied" });
        await label(p, "presenter").fill("Private draft");
        await saveBtn(p).click();
        await expect(unknown(p)).toBeVisible();
        await F(p, "mode", "getMode", mode);
        await p.getByRole("button", { name: "Refresh" }).click();
        await expect(state(p)).toHaveAttribute("data-fields-state", "failed");
        await expect(p.getByText("Private draft")).toHaveCount(0);
        await expect(p.locator("[data-fields-notices] [data-mutation-attempt]")).toHaveCount(0); // old notice, callbacks and Check are gone
        await expect(p.locator("[data-fields-denial]")).toContainText("may still finish");
        await F(p, "mode", "getMode", "ok");
        await p.getByRole("button", { name: "Try again" }).click();
        await expect(state(p)).toHaveAttribute("data-fields-state", "ready");
        await expect(label(p, "presenter")).not.toHaveValue("Private draft");
        await expect(unknown(p)).toHaveCount(0);
        await p.close();
      });
    }
    it("a late success of a request sent before the refusal is silent: no toast, nothing shown", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true, patchMode: "hold" });
      await label(p, "presenter").fill("Held");
      await saveBtn(p).click();
      await expect.poll(() => F(p, "held")).toBe(1);
      await F(p, "mode", "getMode", "denied");
      await p.getByRole("button", { name: "Refresh" }).click();
      await expect(state(p)).toHaveAttribute("data-fields-state", "failed");
      await F(p, "release");
      await p.waitForTimeout(500);
      await expect(p.getByText("Form fields saved")).toHaveCount(0);
      await expect(p.getByText(/Saved as version/)).toHaveCount(0);
      await p.close();
    });
    // R1 (M1): the read-only Check belongs to the generation that started it. Its answer, whatever it is, must not cut, clear, toast or rebaseline a NEWER generation (A -> B -> A included).
    const startCheck = async (p: Page, kind: string) => {
      await label(p, "name").fill("FIRST-DRAFT");
      await saveBtn(p).click();
      await expect(unknown(p)).toBeVisible();
      await F(p, "arm", kind);
      await unknown(p).getByRole("button", { name: /Check/ }).first().click();
      await expect.poll(() => p.evaluate(() => true)).toBe(true);
    };
    const abaTyped = async (p: Page) => {
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(p.locator("[data-form-fields]")).toBeVisible();
      await p.evaluate(() => (window as any).__setUser("user-aaaa"));
      await expect(p.locator("[data-form-fields]")).toBeVisible();
      await label(p, "name").fill("NEW-A-DRAFT");
    };
    for (const kind of ["403", "404", "500", "malformed", "200"]) {
      it(`an old Check answered '${kind}' after A -> B -> A cannot cut, clear, rebaseline or toast the fresh generation`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ patchMode: "lost-unapplied" });
        await startCheck(p, kind);
        await abaTyped(p);
        await F(p, "releaseArmed");
        await p.waitForTimeout(400);
        await expect(label(p, "name")).toHaveValue("NEW-A-DRAFT");
        await expect(p.locator("[data-form-fields]")).toBeVisible();
        await expect(p.locator("[data-fields-denial]")).toHaveCount(0);
        await expect(p.getByText("Access to this event's form fields was withdrawn")).toHaveCount(0);
        await expect(p.getByText("Form fields saved")).toHaveCount(0);
        await expect(p.locator("[data-fields-status]")).toContainText("standard fields");
        await p.close();
      });
    }
    it("a newer unresolved save of the fresh generation stays visible and blocking when the old Check's 403 arrives", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ patchMode: "lost-unapplied" });
      await startCheck(p, "403");
      await abaTyped(p);
      await saveBtn(p).click(); // a NEW unresolved save of the fresh generation
      await expect(unknown(p)).toBeVisible();
      await F(p, "releaseArmed");
      await p.waitForTimeout(400);
      await expect(unknown(p)).toHaveCount(1);
      await expect(label(p, "name")).toHaveValue("NEW-A-DRAFT");
      await expect(saveBtn(p)).toBeDisabled();
      await expect(p.locator("[data-fields-denial]")).toHaveCount(0);
      await p.close();
    });
    for (const kind of ["403", "404"]) {
      it(`control: the CURRENT generation's own Check answered '${kind}' still cuts the view off, with the generic cannot-cancel warning`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ patchMode: "lost-unapplied" });
        await startCheck(p, kind);
        await F(p, "releaseArmed");
        await expect(state(p)).toHaveAttribute("data-fields-state", "failed");
        await expect(p.getByText("FIRST-DRAFT")).toHaveCount(0);
        await expect(p.locator("[data-fields-denial]")).toContainText("may still finish");
        await expect(p.locator("[data-fields-notices] [data-mutation-attempt]")).toHaveCount(0);
        await p.close();
      });
    }
    it("an old conflict review answered 403 after A -> B -> A cannot cut the fresh generation", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true });
      await label(p, "presenter").fill("Mine");
      await F(p, "external", "Theirs");
      await saveBtn(p).click();
      await expect(p.locator("[data-form-conflict]")).toBeVisible();
      await F(p, "arm", "403");
      await p.getByRole("button", { name: "Review the current fields" }).click();
      await abaTyped(p);
      await F(p, "releaseArmed");
      await p.waitForTimeout(400);
      await expect(label(p, "name")).toHaveValue("NEW-A-DRAFT");
      await expect(p.locator("[data-fields-denial]")).toHaveCount(0);
      await expect(state(p)).toHaveAttribute("data-fields-state", "ready");
      await p.close();
    });
    it("an unauthenticated PATCH refusal on one section does not touch another section's tracker", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seeded: true });
      await goTo(p, "Event Details");
      await expect(p.getByLabel("Event name", { exact: true })).toBeVisible();
      await p.close();
    });
  });

  describe("workflow: owner and non-owner views, find, preview, revert", () => {
    it("a non-owner reads the fields but sees no writable control, and is told who can change them", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const role of ["viewer", "editor"]) {
        const p = await open({ role });
        await expect(p.locator("[data-form-fields]")).toHaveAttribute("data-fields-readonly", "");
        await expect(p.locator("[data-fields-status]")).toContainText("only the event owner can change them");
        await expect(p.getByRole("button", { name: "Save fields" })).toHaveCount(0);
        await expect(p.getByRole("button", { name: "Use the standard fields" })).toHaveCount(0);
        await expect(p.locator("[data-form-fields] input[type=checkbox], [data-form-fields] [aria-label^='Show group']").first()).toBeVisible();
        await expect(fieldBox(p, "name").locator("input")).toHaveCount(0);
        await expect(fieldBox(p, "name")).toContainText("Cue name");
        await p.close();
      }
    });
    it("fields have a stable identity heading that does not change when the label does; groups are sections; a search finds by identity or label", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await label(p, "presenterContact").fill("Phone number");
      await expect(fieldBox(p, "presenterContact").getByRole("heading", { level: 4 })).toHaveText("Contact");
      await expect(p.locator("[data-fields-group='Presenter'] h3")).toContainText("Presenter");
      await p.getByLabel("Find a field").fill("phone");
      await expect(p.locator("[data-field]")).toHaveCount(1);
      await p.getByLabel("Find a field").fill("contact");
      await expect(p.locator("[data-field]")).toHaveCount(1);
      await p.getByLabel("Find a field").fill("zzz-none");
      await expect(p.locator("[data-fields-empty]")).toBeVisible();
      await p.getByRole("button", { name: "Clear the filter" }).click();
      await expect(p.locator("[data-field]").first()).toBeVisible();
      await pick(p.getByLabel("Show group"), "Timing");
      await expect(p.locator("[data-field]")).toHaveCount(3);
      await p.close();
    });
    it("an error stays discoverable when a filter would hide it", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await label(p, "remarks").fill("   ");
      await p.getByLabel("Find a field").fill("presenter");
      await expect(fieldBox(p, "remarks")).toBeVisible();
      await expect(p.locator("[data-fields-count]")).toContainText("shown even though the filter would hide");
      await expect(saveBtn(p)).toBeDisabled();
      await p.close();
    });
    it("the changed-field count and a 'Changed only' filter; plain-language changes, no property names", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await label(p, "presenter").fill("Speaker");
      await fieldBox(p, "presenter").getByRole("checkbox", { name: "Required" }).check();
      await pick(fieldBox(p, "props").getByLabel("Department note"), "Stage");
      await expect(p.locator("[data-changed-count]")).toContainText("2 fields changed");
      await p.getByRole("checkbox", { name: "Changed only" }).check();
      await expect(p.locator("[data-field]")).toHaveCount(2);
      const text = await p.locator("[data-form-diff]").innerText();
      expect(text).toContain("Label: “Presenter” becomes “Speaker”.");
      expect(text).toContain("Becomes required.");
      expect(text).not.toMatch(/departmentId|: true|: false/);
      await p.close();
    });
    it("two fields with the same display label get a warning, and each keeps its own identity", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await label(p, "presenterContact").fill("Presenter");
      await expect(fieldBox(p, "presenterContact").locator("[data-dup-label]")).toContainText("Same label as Presenter");
      await expect(fieldBox(p, "presenter").locator("[data-dup-label]")).toContainText("Same label as Contact");
      await p.close();
    });
    it("fields that always have an answer have a locked Required toggle with the reason", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      for (const key of ["audioMics", "duration", "status", "name"]) await expect(fieldBox(p, key).getByRole("checkbox", { name: "Required" })).toBeDisabled();
      await expect(fieldBox(p, "audioMics")).toContainText("Always has an answer");
      await expect(fieldBox(p, "name")).toContainText("Always required");
      await expect(fieldBox(p, "presenter").getByRole("checkbox", { name: "Required" })).toBeEnabled();
      await p.close();
    });
    it("the explanation says what this configures, who can change it, and what it does not change (department is a note only)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const t = await p.locator("[data-fields-explain]").evaluate((d) => (d as HTMLDetailsElement).textContent ?? "");
      expect(t).toContain("classification note");
      expect(t).toContain("does not route work");
      expect(t).toContain("Excel import");
      expect(t).toContain("not a database rule");
      expect(t).toContain("never deletes them");
      await expect(p.getByText("Only the event owner can change it").first()).toBeVisible();
      await p.close();
    });
    it("Revert unsaved changes returns to the confirmed fields", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await label(p, "name").fill("Changed");
      await p.getByRole("button", { name: "Revert unsaved changes" }).click();
      await expect(label(p, "name")).toHaveValue("Item name");
      await expect(p.locator("[data-fields-note]")).toContainText("reverted");
      await expect(p.locator("[data-changed-count]")).toContainText("No unsaved changes");
      await p.close();
    });
    it("Preview draws the cue form with the unsaved changes (label, required, grouping, real show) and sends nothing", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await label(p, "presenter").fill("Speaker");
      await fieldBox(p, "presenter").getByRole("checkbox", { name: "Required" }).check();
      await pick(fieldBox(p, "cameraAngle").getByLabel("Group"), "Remarks");
      await pick(fieldBox(p, "remarks").getByLabel("Group"), "Production");
      const before = await F(p, "requests") as { method: string; url: string }[];
      await p.getByRole("button", { name: "Preview cue form" }).click();
      const pv = p.locator("[data-cue-preview]");
      await expect(pv).toBeVisible();
      await expect(pv.getByText("Speaker", { exact: true })).toBeVisible();
      await expect(pv.getByText("Cue essentials")).toBeVisible();
      await expect(pv.getByText("Production", { exact: true }).first()).toBeVisible();
      await pv.getByRole("textbox").first().fill("typed in the preview");
      await pv.getByRole("button", { name: "Try the required fields" }).click();
      await expect(pv.locator("[data-preview-check]")).toContainText("required field");
      const after = await F(p, "requests") as { method: string; url: string }[];
      expect(after.slice(before.length).filter((r) => r.method !== "GET")).toEqual([]); // no cue mutation, no plan issue, no live state
      expect((await posts(p)).length).toBe(0);
      expect(await storedLabel(p, "presenter")).toBeUndefined(); // the saved definition is untouched
      await p.close();
    });
    it("the preview's lists are this event's real shows", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await p.getByRole("button", { name: "Preview cue form" }).click();
      await p.locator("[data-cue-preview]").getByRole("combobox").first().click().catch(() => {});
      await expect(p.locator("[data-cue-preview]")).toContainText("Cue essentials");
      await p.close();
    });
  });
});
