// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__details, window.__nav) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import { prepare, STUBS, type Prepared } from "../run-authority/build";

// Settings 01: Event Details through the REAL Settings page, section switcher, form, shared mutation lifecycle and leave guard. The outside world (the event row, the route's
// answers and failures) is scripted in qa/nav/details-fixture.ts. This is fixture-level proof of the page's behaviour; it is NOT the real route or database.
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";
beforeAll(async () => {
  prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "details-fixture.ts"));
  ({ browser, skipReason, dir } = prepared);
}, 120_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();
const LONG = 30_000;

const D = (page: Page, fn: string, ...a: any[]) => page.evaluate(([f, args]) => (window as any).__details[f](...args), [fn, a] as [string, any[]]);
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 800 }, ready = true): Promise<Page> {
  const page = await browser!.newPage({ viewport: size });
  page.on("pageerror", (e) => console.warn("[details pageerror]", String(e).slice(0, 300)));
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await page.getByLabel("Event name", { exact: true }).waitFor();
  if (ready) await page.locator("[data-event-details][data-load='ready']").waitFor({ timeout: 8000 }).catch(() => {});
  return page;
}
const name = (p: Page) => p.getByLabel("Event name", { exact: true });
const venue = (p: Page) => p.getByLabel("Venue (optional)", { exact: true });
const date = (p: Page) => p.getByLabel("Start date (optional)", { exact: true });
const save = (p: Page) => p.getByRole("button", { name: "Save changes", exact: true });
const zone = (p: Page) => p.getByRole("button", { name: /^Timezone:/ });
const status = (p: Page) => p.locator("[data-details-status]");
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
// The shell's own links are not mounted in this harness, so a real same-origin link is put on the page: the guard listens on the document, exactly as it does for the app's links.
const addLink = (p: Page) => p.evaluate(() => { if (!document.getElementById("probe-link")) document.body.insertAdjacentHTML("beforeend", '<a id="probe-link" href="/e/event-1/operator">Console</a>'); });
async function pickZone(page: Page, optionName: string | RegExp) {
  await zone(page).click();
  await page.getByRole("option", { name: optionName }).first().click();
}

describe("Event Details through the real Settings page", () => {
  it("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[event details mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  describe("normal save, clears, and what the server stored", () => {
    it("saves, marks only the confirmed revision saved, uses the server's values as the next baseline, and refreshes the shared event identity and clock", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(status(p)).toHaveText("No unsaved changes");
      await name(p).fill("  Autumn Gala  ");
      await expect(status(p)).toHaveText("Unsaved changes");
      await save(p).click();
      await expect(p.getByText("Event details saved", { exact: true })).toBeVisible();
      await expect(status(p)).toHaveText("Saved");
      await expect(name(p)).toHaveValue("Autumn Gala"); // the server's canonical (trimmed) value is the baseline
      const posts = await D(p, "posts");
      expect(posts).toHaveLength(1);
      expect(posts[0].body).toEqual({ name: "Autumn Gala", event_date: "2026-11-20", venue: "Main Hall", timezone: "America/Phoenix" });
      expect(posts[0].baseline).toMatchObject({ name: "Spring Gala", venue: "Main Hall" });
      expect(await p.evaluate(() => (window as any).__nav.refreshes)).toBeGreaterThanOrEqual(1); // the layout (event clock) is re-read
      // a second edit is made from the NEW baseline, so it does not conflict with the first
      await venue(p).fill("Side Hall");
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      expect((await D(p, "posts"))[1].baseline).toMatchObject({ name: "Autumn Gala" });
      expect(await D(p, "row")).toMatchObject({ name: "Autumn Gala", venue: "Side Hall" });
      await p.close();
    });

    it("explicit clears are sent as null (date, venue, zone) and a clock-format change is sent only when changed", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await date(p).fill("");
      await venue(p).fill("");
      await pickZone(p, /^Not set/);
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      expect((await D(p, "posts"))[0].body).toEqual({ name: "Spring Gala", event_date: null, venue: null, timezone: null });
      expect(await D(p, "row")).toMatchObject({ event_date: null, venue: null, timezone: null });
      await expect(zone(p)).toContainText("Not set");
      await p.getByRole("button", { name: /^Times shown as:/ }).click();
      await p.getByRole("option", { name: /^24-hour/ }).click();
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      expect((await D(p, "posts"))[1].body).toMatchObject({ time_format: "24h" });
      await p.close();
    });

    it("offers UTC and America/Phoenix, shows a stored zone the runtime does not list, and saves UTC", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ zone: "US/Pacific" });
      await expect(zone(p)).toContainText("US/Pacific");
      await pickZone(p, /^UTC$/);
      await expect(zone(p)).toContainText("UTC");
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      expect((await D(p, "row")).timezone).toBe("UTC");
      await pickZone(p, /America\/Phoenix/);
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      expect((await D(p, "row")).timezone).toBe("America/Phoenix");
      await p.close();
    });

    it("explains the unset time zone and says what changing it does, without a routine dialog", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(p.locator("[data-tz-hint]")).toContainText("overrides the account owner's default");
      await expect(p.locator("[data-tz-effect]")).toHaveCount(0);
      await pickZone(p, /^UTC$/);
      await expect(p.locator("[data-tz-effect]")).toContainText("not rewritten");
      await expect(p.getByRole("alertdialog")).toHaveCount(0);
      await p.close();
    });
  });

  describe("field validation (client), with the input kept", () => {
    it("refuses a 121-character name and a blank name, allows exactly 120, trims whitespace, and names the field", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await name(p).fill("X".repeat(121));
      await expect(save(p)).toBeDisabled();
      await expect(p.getByText("Keep the name to 120 characters or fewer.")).toBeVisible();
      await expect(name(p)).toHaveAttribute("aria-invalid", "true");
      await expect(name(p)).toHaveValue("X".repeat(121)); // never cut
      await name(p).fill("   ");
      await expect(save(p)).toBeDisabled();
      await expect(p.getByText("Give the event a name.")).toBeVisible();
      await name(p).fill("😀".repeat(120));
      await expect(save(p)).toBeEnabled();
      expect(await D(p, "posts")).toHaveLength(0);
      await p.close();
    });
    it("refuses a 201-character venue; accepts 200", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await venue(p).fill("v".repeat(201));
      await expect(save(p)).toBeDisabled();
      await expect(p.getByText("Keep the venue to 200 characters or fewer.")).toBeVisible();
      await venue(p).fill("v".repeat(200));
      await expect(save(p)).toBeEnabled();
      await p.close();
    });
    it("a leap day is accepted and sent as typed (a date that is not a real day is refused by the date control and by the unit-tested rule before it could be sent)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await date(p).fill("2028-02-29");
      await name(p).fill("Leap");
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      expect((await D(p, "posts"))[0].body.event_date).toBe("2028-02-29");
      await p.close();
    });
  });

  describe("reads: failed, slow, wrong, refused", () => {
    for (const mode of ["error", "malformed", "wrong-id", "no-event"] as const) {
      it(`${mode}: nothing is editable, nothing blank can be saved, and a read-only retry recovers`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ detailsMode: mode }, { width: 1280, height: 800 }, false);
        await expect(p.locator("[data-details-failed]")).toBeVisible();
        await expect(name(p)).toBeDisabled();
        await expect(save(p)).toBeDisabled();
        expect(await D(p, "posts")).toHaveLength(0);
        await D(p, "mode", "detailsMode", "ok");
        await p.getByRole("button", { name: "Read the details again" }).click();
        await expect(name(p)).toBeEnabled();
        await expect(name(p)).toHaveValue("Spring Gala");
        await expect(date(p)).toHaveValue("2026-11-20");
        expect(await D(p, "posts")).toHaveLength(0);
        await p.close();
      });
    }
    it("access refused or event missing: says so, no retry that cannot help, nothing editable", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const mode of ["denied", "missing"]) {
        const p = await open({ detailsMode: mode }, { width: 1280, height: 800 }, false);
        await expect(p.locator(`[data-details-failed]`)).toBeVisible();
        await expect(p.getByRole("button", { name: "Read the details again" })).toHaveCount(0);
        await expect(name(p)).toBeDisabled();
        await p.close();
      }
    });
    it("a slow read keeps the form unavailable (Loading) and a late answer then fills it without anything typed over", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ detailsMode: "hold" }, { width: 1280, height: 800 }, false);
      await expect(p.locator("[data-event-details]")).toHaveAttribute("data-load", "loading");
      await expect(name(p)).toBeDisabled();
      await D(p, "release");
      await expect(name(p)).toBeEnabled();
      await expect(venue(p)).toHaveValue("Main Hall");
      expect(await D(p, "posts")).toHaveLength(0);
      await p.close();
    });
    it("a different account never sees the previous account's typed draft", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await name(p).fill("PRIVATE DRAFT OF ADA");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(name(p)).toHaveValue("Spring Gala");
      await expect(p.locator("body")).not.toContainText("PRIVATE DRAFT OF ADA");
      await p.evaluate(() => (window as any).__setUser(null)); // sign-out
      await expect(name(p)).toBeDisabled();
      expect(await D(p, "posts")).toHaveLength(0);
      await p.close();
    });
  });

  describe("saving: refused, unknown, duplicate, late", () => {
    it("a definite field refusal keeps the draft and says which field and why", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "bad400" });
      await venue(p).fill("Anywhere");
      await save(p).click();
      await expect(p.getByText("The venue can't be used: fixture says no.")).toBeVisible();
      await expect(venue(p)).toHaveValue("Anywhere");
      await expect(p.getByText("Event details saved", { exact: true })).toHaveCount(0);
      await expect(status(p)).toHaveText("Unsaved changes");
      await p.close();
    });
    for (const mode of ["corrupt", "server500", "partial", "wrong-event", "other-values"] as const) {
      it(`${mode}: the outcome is not known; it is never "saved", nothing is resent, and the draft stays`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ saveMode: mode });
        await name(p).fill("Changed name");
        await save(p).click();
        await expect(p.locator("[data-mutation-attempt='details-save'][data-phase='unknown']")).toBeVisible();
        await expect(p.getByText("Event details saved", { exact: true })).toHaveCount(0);
        await expect(status(p)).toHaveText("Not confirmed. See below.");
        await expect(save(p)).toBeDisabled();
        await expect(name(p)).toHaveValue("Changed name");
        await p.waitForTimeout(400);
        expect(await D(p, "posts")).toHaveLength(1); // no automatic resend
        await p.close();
      });
    }
    it("a lost answer after a real commit: the read-only check reports what the server shows, claims nothing more, and sends nothing", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "lost" });
      await name(p).fill("Committed name");
      await save(p).click();
      await expect(p.locator("[data-mutation-attempt='details-save'][data-phase='unknown']")).toBeVisible();
      await p.getByRole("button", { name: "Check what the server shows" }).click();
      const note = p.locator("[data-mutation-attempt='details-save']").locator("xpath=..");
      await expect(note).toContainText("The server shows name “Committed name”");
      await expect(note).toContainText("does not tell which request stored them");
      expect(await D(p, "posts")).toHaveLength(1);
      await p.close();
    });
    it("a save that never answers is unknown after the deadline, not saved and not 'nothing changed'", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "hang" });
      await name(p).fill("Hung");
      await save(p).click();
      await expect(p.locator("[data-mutation-attempt='details-save'][data-phase='pending']")).toBeVisible();
      await expect(p.locator("[data-mutation-attempt='details-save'][data-phase='unknown']")).toBeVisible({ timeout: 20_000 });
      await expect(p.locator("[data-mutation-attempt='details-save']")).toContainText("may or may not have been applied");
      await expect(p.getByText("Event details saved", { exact: true })).toHaveCount(0);
      expect(await D(p, "posts")).toHaveLength(1);
      await p.close();
    }, 40_000);
    it("a double press sends one request", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "hold" });
      await name(p).fill("Once");
      await save(p).dblclick();
      await p.waitForTimeout(300);
      expect(await D(p, "posts")).toHaveLength(1);
      await D(p, "finish");
      await expect(status(p)).toHaveText("Saved");
      await p.close();
    });
    it("typing after Save was pressed survives the late answer: only the sent revision is marked saved", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "hold" });
      await name(p).fill("Sent revision");
      await save(p).click();
      await expect(status(p)).toHaveText("Saving…");
      await venue(p).fill("Typed while saving");
      await D(p, "finish");
      await expect(p.getByText("Event details saved", { exact: true })).toBeVisible();
      await expect(venue(p)).toHaveValue("Typed while saving");
      await expect(name(p)).toHaveValue("Sent revision");
      await expect(status(p)).toHaveText("Unsaved changes"); // the newer text is still unsaved
      expect(await D(p, "row")).toMatchObject({ name: "Sent revision", venue: "Main Hall" });
      await p.close();
    });
  });

  describe("two owners and stale baselines", () => {
    it("a stale save is refused with a conflict that shows both sides, keeps the draft, and nothing is overwritten", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await name(p).fill("My new name");
      await D(p, "setRow", { venue: "Other owner's hall", name: "Other owner's name" }); // another owner saved meanwhile
      await save(p).click();
      const c = p.locator("[data-details-conflict]");
      await expect(c).toBeVisible();
      await expect(c).toContainText("Other owner's name");
      await expect(c).toContainText("My new name");
      await expect(name(p)).toHaveValue("My new name");
      await expect(p.getByText("Event details saved", { exact: true })).toHaveCount(0);
      expect(await D(p, "row")).toMatchObject({ name: "Other owner's name", venue: "Other owner's hall" });
      // use the stored values: the draft is replaced on purpose
      await p.getByRole("button", { name: "Use the stored values" }).click();
      await expect(name(p)).toHaveValue("Other owner's name");
      await expect(venue(p)).toHaveValue("Other owner's hall");
      await expect(status(p)).toHaveText("No unsaved changes");
      await p.close();
    });
    it("'keep my edits and review' keeps only what I changed on top of the stored values: a stale form cannot put an old value back; saving again is a deliberate second step that succeeds", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await name(p).fill("My new name"); // the only thing I edit
      await D(p, "setRow", { venue: "Other owner's hall", event_date: "2026-12-01" }); // another owner changed the venue and date meanwhile
      await save(p).click();
      await expect(p.locator("[data-details-conflict]")).toBeVisible();
      await expect(p.locator("[data-details-conflict]")).toContainText("You did not change this");
      await p.getByRole("button", { name: "Keep my edits and review" }).click();
      expect(await D(p, "posts")).toHaveLength(1); // nothing was sent automatically
      await expect(name(p)).toHaveValue("My new name");
      await expect(venue(p)).toHaveValue("Other owner's hall"); // not restored to what I had opened
      await expect(date(p)).toHaveValue("2026-12-01");
      await expect(status(p)).toHaveText("Unsaved changes");
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      expect(await D(p, "row")).toMatchObject({ name: "My new name", venue: "Other owner's hall", event_date: "2026-12-01" });
      await p.close();
    });
  });

  describe("drafts and leaving", () => {
    for (const [label, size] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
      it(`${label}: Details → another section → Details keeps the typed draft, still unsaved, and it saves`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({}, size);
        await name(p).fill("UNSAVED NAME");
        await venue(p).fill("UNSAVED ROOM");
        await goTo(p, "Navigation");
        await expect(p.locator("[data-event-details]")).toHaveCount(0); // the panel really was unmounted
        await goTo(p, "Auditoriums");
        await goTo(p, "Event Details");
        await expect(name(p)).toHaveValue("UNSAVED NAME");
        await expect(venue(p)).toHaveValue("UNSAVED ROOM");
        await expect(status(p)).toHaveText("Unsaved changes");
        await save(p).click();
        await expect(status(p)).toHaveText("Saved");
        await p.close();
      }, LONG);
    }
    it("a pristine form leaves normally: no question, no reload warning, no history entry", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const warned = await p.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
      expect(warned).toBe(false);
      expect(await p.evaluate(() => JSON.stringify(history.state))).not.toContain("kfCueEditor");
      await addLink(p);
      // The guard runs first (capture, registered earlier); this later listener only records whether it stopped the click, then stops the real navigation itself.
      const intercepted = await p.evaluate(() => new Promise<boolean>((res) => {
        const l = (e: Event) => { res(e.defaultPrevented); e.preventDefault(); document.removeEventListener("click", l, true); };
        document.addEventListener("click", l, true);
        document.getElementById("probe-link")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      }));
      expect(intercepted).toBe(false);
      await expect(p.getByRole("alertdialog")).toHaveCount(0);
      await p.close();
    }, LONG);
    it("typed text is protected on reload, on a link, and on browser Back, and each question can be answered either way", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await name(p).fill("Do not lose me");
      const warned = await p.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
      expect(warned).toBe(true);
      // a link to another page
      await addLink(p);
      {
        await p.locator("#probe-link").click();
        const dlg = p.getByRole("alertdialog");
        await expect(dlg).toContainText("Nothing has been sent");
        await dlg.getByRole("button", { name: "Keep editing" }).click();
        await expect(name(p)).toHaveValue("Do not lose me");
        expect(await p.evaluate(() => (window as any).__nav.pushes)).toEqual([]);
        await p.locator("#probe-link").click();
        await p.getByRole("alertdialog").getByRole("button", { name: "Leave" }).click();
        expect((await p.evaluate(() => (window as any).__nav.pushes)).length).toBe(1);
      }
      // browser Back: exactly one entry owned; Back asks; Keep editing restores it (no second entry is added)
      const before = await p.evaluate(() => history.length);
      expect(await p.evaluate(() => JSON.stringify(history.state))).toContain("kfCueEditor");
      await p.evaluate(() => history.back());
      await expect(p.getByRole("alertdialog")).toContainText("Nothing has been sent");
      await p.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
      await expect(name(p)).toHaveValue("Do not lose me");
      expect(await p.evaluate(() => JSON.stringify(history.state))).toContain("kfCueEditor");
      expect((await p.evaluate(() => history.length)) - before).toBeLessThanOrEqual(1);
      // saving makes the page clean again, and the owned entry is stepped over
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      await expect.poll(() => p.evaluate(() => JSON.stringify(history.state))).not.toContain("kfCueEditor");
      await p.close();
    }, LONG);
    it("while a save is on its way or unknown the question says discarding does not cancel it", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "hold" });
      await name(p).fill("Sending");
      await save(p).click();
      await expect(status(p)).toHaveText("Saving…");
      await addLink(p);
      await p.locator("#probe-link").click();
      await expect(p.getByRole("alertdialog")).toContainText("Leaving does not cancel it");
      await p.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
      await D(p, "finish");
      await p.close();
    }, LONG);
  });

  describe("support summary beside the form (Settings 01 addendum)", () => {
    it("Preview, Refresh, Copy and Download change no draft, send no request, and the default view shows no raw JSON", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await name(p).fill("Typed, unsaved");
      const gets0 = await D(p, "gets");
      await p.locator("[data-support-context] > summary").click(); // the Support summary is a disclosure, closed until opened
      await p.getByRole("button", { name: "Preview summary" }).click();
      await expect(p.getByRole("group", { name: "Support summary" })).toContainText("Connection to the show");
      await p.getByRole("button", { name: "Refresh summary" }).click();
      await p.getByRole("button", { name: "Copy summary" }).click();
      const dl = p.waitForEvent("download");
      await p.getByRole("button", { name: "Download summary" }).click();
      await dl;
      await expect(name(p)).toHaveValue("Typed, unsaved");
      await expect(status(p)).toHaveText("Unsaved changes");
      expect(await D(p, "posts")).toHaveLength(0);
      expect(await D(p, "gets")).toBe(gets0);
      expect(await p.locator("[data-support-context]").innerText()).not.toMatch(/"redacted"|"userAgent"/);
      await p.close();
    });
  });

  describe("residual corrections (retest round)", () => {
    // F1: a conflict that arrives after the person kept typing keeps the CURRENT draft, as edits relative to the baseline they opened.
    it("F1: a late 409 keeps text typed after Save; fields the other owner changed take the stored value only where I did not edit", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "hold409" });
      await name(p).fill("SENT A");
      await save(p).click();
      await expect(status(p)).toHaveText("Saving…");
      await name(p).fill("NEWER B"); // edited again after Save
      await venue(p).fill("NEWER VENUE"); // a field not in the sent revision's edits
      await D(p, "setRow", { name: "Other name", venue: "Other venue", event_date: "2026-12-01" });
      await D(p, "release409");
      await expect(p.locator("[data-details-conflict]")).toBeVisible();
      await expect(name(p)).toHaveValue("NEWER B");
      await p.getByRole("button", { name: "Keep my edits and review" }).click();
      await expect(name(p)).toHaveValue("NEWER B");
      await expect(venue(p)).toHaveValue("NEWER VENUE");
      await expect(date(p)).toHaveValue("2026-12-01"); // untouched by me: the stored value
      expect(await D(p, "posts")).toHaveLength(1); // no automatic resend
      await expect(status(p)).toHaveText("Unsaved changes");
      await p.close();
    });
    it("F1: an edit made after Save and then put back to its opening value counts as untouched and takes the stored value", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "hold409" });
      await name(p).fill("SENT A");
      await venue(p).fill("Sent venue");
      await save(p).click();
      await venue(p).fill("Main Hall"); // back to what I opened (Main Hall)
      await D(p, "setRow", { venue: "Other venue" });
      await D(p, "release409");
      await expect(p.locator("[data-details-conflict]")).toBeVisible();
      await p.getByRole("button", { name: "Keep my edits and review" }).click();
      await expect(name(p)).toHaveValue("SENT A");
      await expect(venue(p)).toHaveValue("Other venue");
      await p.close();
    });
    it("F1: the same field changed by the other owner and by me keeps mine; and Use the stored values replaces everything on purpose", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "hold409" });
      await name(p).fill("SENT A");
      await save(p).click();
      await name(p).fill("My later name");
      await D(p, "setRow", { name: "Their name" });
      await D(p, "release409");
      await expect(p.locator("[data-details-conflict]")).toContainText("My later name");
      await p.getByRole("button", { name: "Keep my edits and review" }).click();
      await expect(name(p)).toHaveValue("My later name");
      await p.close();
    });
    it("F1: a refusal that arrives only AFTER the deadline still becomes the conflict, with the latest draft", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "hold409" });
      await name(p).fill("SENT A");
      await save(p).click();
      await expect(p.locator("[data-mutation-attempt='details-save'][data-phase='unknown']")).toBeVisible({ timeout: 20_000 });
      await name(p).fill("Typed after the timeout");
      await D(p, "setRow", { venue: "Other venue" });
      await D(p, "release409");
      await expect(p.locator("[data-details-conflict]")).toBeVisible();
      await expect(p.locator("[data-mutation-attempt='details-save']")).toHaveCount(0); // not a second notice
      await p.getByRole("button", { name: "Keep my edits and review" }).click();
      await expect(name(p)).toHaveValue("Typed after the timeout");
      await expect(venue(p)).toHaveValue("Other venue");
      expect(await D(p, "posts")).toHaveLength(1);
      await p.close();
    }, 45_000);

    // F2: attempts, check text, blocking and late answers belong to event + account + generation.
    it("F2: an unknown attempt and its check text vanish for another account, which can save; A coming back gets a clean slate", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "lost", row: { name: "PRIVATE ACCOUNT A EVENT" } });
      await name(p).fill("PRIVATE A EDIT");
      await save(p).click();
      await p.getByRole("button", { name: "Check what the server shows" }).click();
      await expect(p.locator("[data-mutation-attempt]")).toContainText("The server shows name “PRIVATE A EDIT”");
      await D(p, "mode", "saveMode", "ok");
      await D(p, "setRow", { name: "ACCOUNT B EVENT" });
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(name(p)).toHaveValue("ACCOUNT B EVENT");
      await expect(p.locator("[data-mutation-attempt]")).toHaveCount(0);
      await expect(p.locator("body")).not.toContainText("PRIVATE A EDIT");
      await name(p).fill("B edit");
      await expect(save(p)).toBeEnabled(); // not blocked by A's unresolved attempt
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      await p.evaluate(() => (window as any).__setUser("user-aaaa")); // A -> B -> A
      await expect(p.locator("[data-mutation-attempt]")).toHaveCount(0);
      await expect(status(p)).toHaveText("No unsaved changes");
      await p.close();
    });
    it("F2: sign-out drops the attempt; a send still in flight for A answers later without touching B (no toast, no refresh, no block)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "hold" });
      await name(p).fill("A held edit");
      await save(p).click();
      await expect(status(p)).toHaveText("Saving…");
      const refreshes0 = await p.evaluate(() => (window as any).__nav.refreshes);
      await D(p, "mode", "saveMode", "ok");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(p.locator("[data-mutation-attempt]")).toHaveCount(0);
      await expect(save(p)).toHaveCount(1);
      await name(p).fill("B typing");
      await D(p, "finish"); // A's held request finally answers (and was really applied)
      await p.waitForTimeout(500);
      await expect(p.getByText("Event details saved", { exact: true })).toHaveCount(0);
      await expect(name(p)).toHaveValue("B typing");
      await expect(status(p)).toHaveText("Unsaved changes");
      expect(await p.evaluate(() => (window as any).__nav.refreshes)).toBe(refreshes0);
      await expect(save(p)).toBeEnabled();
      await p.evaluate(() => (window as any).__setUser(null));
      await expect(p.locator("[data-mutation-attempt]")).toHaveCount(0);
      await p.close();
    });
    it("F2: a read-only check still in flight for A answers into nothing once B is signed in", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "lost" });
      await name(p).fill("A edit");
      await save(p).click();
      await D(p, "mode", "detailsMode", "hold"); // the check's read will hang
      await p.getByRole("button", { name: "Check what the server shows" }).click();
      await D(p, "mode", "detailsMode", "ok");
      await D(p, "setRow", { name: "ACCOUNT B EVENT" });
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(name(p)).toHaveValue("ACCOUNT B EVENT");
      await D(p, "release"); // the old check finally answers
      await p.waitForTimeout(400);
      await expect(p.locator("[data-mutation-attempt]")).toHaveCount(0);
      await expect(p.locator("body")).not.toContainText("The server shows name");
      await p.close();
    });

    // F3: a read-back is an observation.
    it("F3: the check never says the request was not applied; a matching read-back keeps the uncertainty, a different one says it cannot tell which request stored it", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "server500" });
      await name(p).fill("Attempted");
      await save(p).click();
      await p.getByRole("button", { name: "Check what the server shows" }).click();
      const box = p.locator("[data-mutation-attempt='details-save']").locator("xpath=..");
      await expect(box).toContainText("These match the values from before your change");
      await expect(box).toContainText("cannot tell whether your request was applied, is still on its way, or never arrived");
      expect(await box.innerText()).not.toMatch(/has not been applied|nothing was applied|safe to/i);
      await D(p, "setRow", { venue: "Changed elsewhere" });
      await p.getByRole("button", { name: "Check again" }).click();
      await expect(box).toContainText("does not tell which request stored them");
      await p.close();
    });

    // F4: absent is not null.
    it("F4: a partial initial read (id and name only) is a visible, retryable error: not editable, nothing blank to save", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ detailsMode: "partial" }, { width: 1280, height: 800 }, false);
      await expect(p.locator("[data-details-failed='invalid']")).toBeVisible();
      await expect(p.locator("[data-details-failed]")).toContainText("incomplete");
      await expect(name(p)).toBeDisabled();
      await expect(save(p)).toBeDisabled();
      await D(p, "mode", "detailsMode", "ok");
      await p.getByRole("button", { name: "Read the details again" }).click();
      await expect(name(p)).toBeEnabled();
      await expect(date(p)).toHaveValue("2026-11-20");
      expect(await D(p, "posts")).toHaveLength(0);
      await p.close();
    });
    it("F4: a partial acknowledgement is unknown even when the intended optional values are null", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ saveMode: "partial-name", row: { event_date: null, venue: null, timezone: null } });
      await name(p).fill("New title");
      await save(p).click();
      await expect(p.locator("[data-mutation-attempt='details-save'][data-phase='unknown']")).toBeVisible();
      await expect(status(p)).not.toHaveText("Saved");
      await expect(p.getByText("Event details saved", { exact: true })).toHaveCount(0);
      await p.close();
    });
    it("F4 control: a COMPLETE row whose optional columns are null reads, edits and saves normally", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ row: { event_date: null, venue: null, timezone: null } });
      await expect(name(p)).toBeEnabled();
      await expect(date(p)).toHaveValue("");
      await expect(zone(p)).toContainText("Not set");
      await name(p).fill("Plain title");
      await save(p).click();
      await expect(status(p)).toHaveText("Saved");
      expect((await D(p, "posts"))[0].body).toEqual({ name: "Plain title", event_date: null, venue: null, timezone: null });
      await p.close();
    });
  });

  describe("who may write", () => {
    it("a viewer sees the current values and the reason, and has no save", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ role: "viewer" });
      await expect(date(p)).toHaveValue("2026-11-20");
      await expect(name(p)).toBeDisabled();
      await expect(save(p)).toHaveCount(0);
      await expect(p.getByText("Only the event owner can change this.", { exact: false }).first()).toBeVisible();
      expect(await D(p, "posts")).toHaveLength(0);
      await p.close();
    });
  });

  describe("layout", () => {
    for (const w of [320, 390, 768, 1024, 1280]) {
      it(`${w}px: no horizontal scroll with a long unbroken value, the form stays usable`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ row: { name: "N".repeat(110), venue: "V".repeat(150) } }, { width: w, height: 900 });
        const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        await expect(save(p)).toBeVisible();
        await p.close();
      });
    }
  });
});
