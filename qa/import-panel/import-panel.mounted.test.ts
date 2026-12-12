// @vitest-environment node
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";

// Mounted interaction tests for the ACTUAL CSV import panel, in a real
// Chromium, with REAL keystrokes (pressSequentially, keyboard.press), a faked
// clock for deadlines, and an in-page queue standing in for the network. No
// request leaves the page: there is no server and no database.
//
// Real Chromium may not launch where the tests run (it cannot inside the
// Claude sandbox). Then these tests are SKIPPED and say so; they are not
// counted as passing. Run them with a launchable browser:
//   npx vitest run qa/import-panel
const root = path.resolve(__dirname, "../..");
let browser: Browser | null = null;
let skipReason: string | null = null;
let dir = "";

beforeAll(async () => {
  try {
    browser = await chromium.launch();
  } catch (e) {
    skipReason = `Chromium could not launch here (${String(e).split("\n")[0]})`;
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "import-panel-"));
  await build({
    entryPoints: [path.join(__dirname, "entry.tsx")],
    outfile: path.join(dir, "bundle.js"),
    bundle: true,
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(root, "node_modules")],
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: 'var process={env:{NODE_ENV:"development"}};' },
    logLevel: "silent",
    plugins: [{ name: "alias", setup(b) { b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind })); } }],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.__cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));</script><script src="bundle.js"></script>');
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const prog = (id: string, order: number, title: string) => ({ id, order, type: "item", title, presenter: null, presenterRequirement: null, presenterContact: null, partitionId: null, scheduledStart: "9:00 AM", scheduledEnd: "9:10 AM", durationMinutes: 10, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, notes: null, status: "confirmed", colorTag: null });
const sess = (id: string, day: string, label: string, cues: string[]) => ({ id, sheetName: id, eventName: "Fixture event", dayLabel: day, sessionLabel: label, items: cues.map((c, i) => prog(`${id}-c${i}`, i + 1, c)), partitions: [] });
// Realistic ids: one arbitrary/suffixed, one renamed (id no longer matches its labels), one sharing labels with another.
const SESSIONS = [
  sess("venue-main~a1b2c3d4", "Day 1", "Morning", ["Welcome", "Keynote"]),
  sess("day-1-morning", "Day 1", "Opening (renamed)", ["Old A"]),
  sess("other-uuid-7", "Day 1", "Morning", ["Other A", "Other B"]),
  sess("day-1-evening", "Day 1", "Closing", ["Dinner"]),
];

async function open(cfg: { sessions?: unknown[]; defaultSessionId?: string | null; eventId?: string } = {}): Promise<Page> {
  const page = await browser!.newPage();
  await page.clock.install();
  const full = { eventId: "event-1", sessions: SESSIONS, defaultSessionId: SESSIONS[0].id, ...cfg };
  await page.goto(`file://${path.join(dir, "index.html")}#${encodeURIComponent(JSON.stringify(full))}`);
  await page.getByLabel("Pasted table").waitFor();
  return page;
}
const paste = async (page: Page, text: string) => {
  await page.getByLabel("Pasted table").fill(text);
};
const h = <T,>(page: Page, expr: string): Promise<T> => page.evaluate(`(${expr})(window.__h)`) as Promise<T>;
const posts = (page: Page) => h<{ url: string; body: { eventId: string; sheet: { sessions: { id: string; day_label: string; session_label: string }[]; partitions: { session_id: string }[]; programs: { session_id: string; name: string; duration: number; start_time: string | null; status: string }[] } } | null }[]>(page, "(x)=>x.posts()");
async function confirmImport(page: Page) {
  await page.getByLabel(/I understand this replaces|I understand this creates/).check();
  await page.getByRole("button", { name: "Confirm import" }).click();
}
async function pickDestination(page: Page, label: string) {
  await page.getByRole("button", { name: /Destination session/ }).click();
  await page.getByRole("option", { name: label }).first().click();
}

describe("CSV import panel, mounted in a real browser", () => {
  it.skipIf(false)("is skipped, loudly, when no browser can launch", () => {
    if (skipReason) console.warn(`[import-panel mounted tests SKIPPED] ${skipReason}`);
    expect(true).toBe(true);
  });

  describe("F2: the correction field survives typing", () => {
    it("typing 90 key by key keeps the same focused input; nothing is validated until Enter; the payload has 90", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open();
      await paste(page, "Item,Duration\nTalk,1:30");
      const field = page.getByLabel("Correct Duration (minutes) for row 1");
      await field.click();
      await page.keyboard.press("9");
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("9");
      await page.keyboard.press("0");
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("90");
      // typing alone changed nothing: still an error row, no 9-minute cue
      await expect(page.getByText("0 to import").or(page.getByText(/to import, 1 with errors/))).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(page.getByText(/1 to import, 0 with errors/)).toBeVisible();
      // the editor is still there, showing the applied value, and still editable
      await expect(field).toHaveValue("90");
      await expect(page.getByText("Applied: “90”.")).toBeVisible();
      await page.getByRole("button", { name: "Confirm import" }).isDisabled();
      await confirmImport(page);
      const sent = await posts(page);
      expect(sent).toHaveLength(1);
      expect(sent[0].body!.sheet.programs[0].duration).toBe(90);
      await page.close();
    }, 30_000);

    it("replacing a correction (120), then removing it, then re-correcting, ends with the right payload", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open();
      await paste(page, "Item,Duration\nTalk,1:30");
      const field = page.getByLabel("Correct Duration (minutes) for row 1");
      await field.click();
      await page.keyboard.type("90");
      await page.keyboard.press("Enter");
      await expect(page.getByText(/1 to import, 0 with errors/)).toBeVisible();
      await field.click();
      await field.press("ControlOrMeta+a");
      await page.keyboard.type("120");
      await expect(field).toBeFocused();
      await expect(page.getByText("Not applied yet.")).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Applied: “120”.")).toBeVisible();
      await page.getByRole("button", { name: "Remove" }).click();
      await expect(page.getByText(/0 to import, 1 with errors|1 with errors/)).toBeVisible();
      await expect(page.getByLabel("Pasted table")).toHaveValue("Item,Duration\nTalk,1:30"); // original untouched
      await field.click();
      await page.keyboard.type("45");
      await field.press("Tab"); // leaving the field commits it
      await expect(page.getByText(/1 to import, 0 with errors/)).toBeVisible();
      await confirmImport(page);
      expect((await posts(page))[0].body!.sheet.programs[0].duration).toBe(45);
      await page.close();
    }, 30_000);

    it("a full AM/PM time typed one character at a time is not judged half-typed", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open();
      await paste(page, "Item,Start,Duration (min)\nTalk,9:30,20");
      const field = page.getByLabel("Correct Start time for row 1");
      await field.click();
      for (const ch of "9:30 AM") {
        await page.keyboard.press(ch === " " ? "Space" : ch);
        await expect(field).toBeFocused();
      }
      await page.keyboard.press("Enter");
      await expect(page.getByText(/1 to import, 0 with errors/)).toBeVisible();
      await confirmImport(page);
      expect((await posts(page))[0].body!.sheet.programs[0].start_time).toBe("9:30 AM");
      await page.close();
    }, 30_000);

    it("a text correction (status) and Confirm being held back while a correction is typed but not applied", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open();
      await paste(page, "Item,Status,Duration (min)\nTalk,maybe,20");
      const field = page.getByLabel("Correct Status for row 1");
      await field.click();
      await page.keyboard.type("dra");
      await expect(page.getByText("You have a correction typed but not applied")).toBeVisible();
      await expect(page.getByRole("button", { name: "Confirm import" })).toBeDisabled();
      await page.keyboard.type("ft");
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(page.getByText(/1 to import, 0 with errors/)).toBeVisible();
      await confirmImport(page);
      expect((await posts(page))[0].body!.sheet.programs[0].status).toBe("draft");
      await page.close();
    }, 30_000);
  });

  describe("F1: the payload targets the session that was chosen", () => {
    const CSV = "Item,Section,Start,Duration (min)\nWelcome,Opening,9:00 AM,10\nTalk,Main,9:10 AM,20";
    for (const [label, id] of [
      ["Day 1 • Morning", "venue-main~a1b2c3d4"],
      ["Day 1 • Opening (renamed)", "day-1-morning"],
      ["Day 1 • Closing", "day-1-evening"],
    ] as const) {
      it(`replacing “${label}” sends its stored id ${id} everywhere, and the server-side mapping writes into that same session`, async (ctx) => {
        if (skipReason) return ctx.skip();
        const page = await open();
        await paste(page, CSV);
        await pickDestination(page, label);
        await confirmImport(page);
        const [p] = await posts(page);
        expect(p.body!.sheet.sessions).toHaveLength(1);
        expect(p.body!.sheet.sessions[0].id).toBe(id);
        expect(new Set(p.body!.sheet.partitions.map((x) => x.session_id))).toEqual(new Set([id]));
        expect(new Set(p.body!.sheet.programs.map((x) => x.session_id))).toEqual(new Set([id]));
        const target = await h<{ submitted: string; writesInto: string; existed: boolean }[]>(page, "(x)=>x.target(0)");
        expect(target).toEqual([{ submitted: id, writesInto: id, existed: true }]);
        await page.close();
      }, 30_000);
    }
    it("two sessions with the same labels (Day 1 • Morning) are told apart by id", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ defaultSessionId: "other-uuid-7" });
      await paste(page, CSV);
      await confirmImport(page);
      expect((await posts(page))[0].body!.sheet.sessions[0].id).toBe("other-uuid-7");
      await page.close();
    }, 30_000);
    it("a NEW session whose labels slug to an existing id gets a different id, and is reported as new, not as a replacement", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open();
      await paste(page, CSV);
      await page.getByRole("button", { name: /Destination session/ }).click();
      await page.getByRole("option", { name: "A new session…" }).click();
      await page.getByPlaceholder("Day 1").fill("Day 1");
      await page.getByPlaceholder("Morning").fill("Evening");
      await confirmImport(page);
      const [p] = await posts(page);
      expect(p.body!.sheet.sessions[0].id).toBe("day-1-evening-2");
      const target = await h<{ writesInto: string; existed: boolean }[]>(page, "(x)=>x.target(0)");
      expect(target[0]).toMatchObject({ writesInto: "day-1-evening-2", existed: false });
      await page.close();
    }, 30_000);
    it("a new session with the same labels as an existing one is refused rather than creating a look-alike", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open();
      await paste(page, CSV);
      await page.getByRole("button", { name: /Destination session/ }).click();
      await page.getByRole("option", { name: "A new session…" }).click();
      await page.getByPlaceholder("Day 1").fill("day 1");
      await page.getByPlaceholder("Morning").fill("MORNING");
      await expect(page.getByText(/already exists/)).toBeVisible();
      await page.getByLabel(/I understand this creates/).check();
      await expect(page.getByRole("button", { name: "Confirm import" })).toBeDisabled();
      expect(await posts(page)).toHaveLength(0);
      await page.close();
    }, 30_000);
  });

  describe("F4: the backup link", () => {
    it("is built before any POST, carries the event and the chosen session, and follows a destination change", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open({ eventId: "event 1&x" });
      await paste(page, "Item\nTalk");
      const link = page.getByRole("link", { name: "Download the current session as CSV" });
      const parse = async () => {
        const u = new URL((await link.getAttribute("href"))!, "http://app.test");
        return { path: u.pathname, ...Object.fromEntries(u.searchParams) };
      };
      expect(await parse()).toEqual({ path: "/api/cue-sheet/export", format: "csv", pack: "full", eventId: "event 1&x", sessionId: "venue-main~a1b2c3d4" });
      await pickDestination(page, "Day 1 • Closing");
      expect(await parse()).toMatchObject({ eventId: "event 1&x", sessionId: "day-1-evening" });
      expect(await posts(page)).toHaveLength(0);
      await page.close();
    }, 30_000);
  });

  describe("F3: an unknown import outcome", () => {
    const CSV = "Item,Duration (min)\nWelcome,10\nTalk,20";
    const startImport = async () => {
      const page = await open();
      await paste(page, CSV);
      await confirmImport(page);
      return page;
    };
    const readRows = (ids: string[], names: string[]) => ids.map((id, i) => ({ id, sort_order: i + 1, name: names[i], type: "item", start_time: null, end_time: null, duration: [10, 20][i], status: "confirmed", presenter: null, remarks: null }));

    const RESEND = /send the same|send again|resend|retry|continue|looks imported|mark.*done/i;
    const noResendAnywhere = async (page: Page) => {
      await expect(page.getByRole("button", { name: RESEND })).toHaveCount(0);
      await expect(page.getByRole("link", { name: RESEND })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Confirm import" })).toHaveCount(0);
    };

    it("normal first attempt: a validated success completes once, with the server's session ids", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await startImport();
      await page.evaluate("window.__h.answerSuccess(0)");
      await expect.poll(() => h<unknown[]>(page, "(x)=>x.done()").then((d) => d.length)).toBe(1);
      const [d] = await h<{ sessionIds: Record<string, string>; programs: unknown[] }[]>(page, "(x)=>x.done()");
      expect(Object.values(d.sessionIds)).toEqual(["venue-main~a1b2c3d4"]);
      expect(d.programs).toHaveLength(2);
      expect(await posts(page)).toHaveLength(1);
      await page.close();
    }, 30_000);

    it("a lost answer is UNRESOLVED: no resend or continue action exists anywhere, checks are read-only, source and corrections stay", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open();
      await paste(page, "Item,Duration (min)\nWelcome,1:30\nTalk,20");
      const field = page.getByLabel("Correct Duration (minutes) for row 1");
      await field.click();
      await page.keyboard.type("90");
      await page.keyboard.press("Enter");
      await confirmImport(page);
      const frozen = JSON.stringify((await posts(page))[0].body);
      await page.evaluate("window.__h.rejectPost(0)");
      const card = page.getByRole("group", { name: "Unresolved import" });
      await expect(card).toBeVisible();
      await expect(page.getByLabel("Pasted table")).toBeDisabled();
      await expect(page.getByLabel("Pasted table")).toHaveValue("Item,Duration (min)\nWelcome,1:30\nTalk,20"); // the original, untouched
      await expect(page.getByLabel("Correct Duration (minutes) for row 1")).toHaveValue("90"); // the correction, kept
      await expect(card.getByText(/the first request may still be running|may still be running/)).toBeVisible();
      const gets = await h<{ url: string }[]>(page, "(x)=>x.gets()");
      expect(gets).toHaveLength(1); // the automatic read-only look
      expect(new URL(gets[0].url, "http://app.test").searchParams.get("sessionId")).toBe("venue-main~a1b2c3d4");
      await page.evaluate("window.__h.answerGet(0, " + JSON.stringify(readRows(["venue-main~a1b2c3d4-c0", "venue-main~a1b2c3d4-c1"], ["Welcome", "Keynote"])) + ")");
      await expect(card.getByText(/same 2 cue ids it had before this attempt/)).toBeVisible();
      await expect(card.getByText(/does not mean nothing happened/)).toBeVisible();
      await expect(card.getByText(/Not compared: .*props/)).toBeVisible();
      await expect(card).not.toContainText(/unchanged|not applied|provabl|very likely/i);
      await noResendAnywhere(page);
      await expect(page.getByRole("link", { name: "Open the session to inspect it" })).toHaveAttribute("href", /\/e\/event-1\/operator\/cue-sheet\?session=venue-main~a1b2c3d4$/);
      // every read-only check is a GET; nothing here can produce a second POST
      await page.getByRole("button", { name: "Check the session (read only)" }).click();
      await page.evaluate("window.__h.answerGet(1, " + JSON.stringify(readRows(["venue-main~a1b2c3d4-c0", "venue-main~a1b2c3d4-c1"], ["Edited by someone", "Keynote"])) + ")");
      await page.clock.runFor(120_000);
      const sent = await posts(page);
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent[0].body)).toBe(frozen);
      expect(await h<unknown[]>(page, "(x)=>x.done()")).toHaveLength(0);
      await page.close();
    }, 30_000);

    it("a session that matches on the compared fields is only an observation: no completion, no onDone, no continue", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await startImport();
      await page.evaluate("window.__h.rejectPost(0)");
      await page.waitForFunction("window.__h.gets().length === 1");
      await page.evaluate("window.__h.answerGet(0, " + JSON.stringify(readRows(["n1", "n2"], ["Welcome", "Talk"])) + ")");
      const card = page.getByRole("group", { name: "Unresolved import" });
      await expect(card.getByText(/On the compared fields .* the rows match what this import would create/)).toBeVisible();
      await expect(card.getByText(/cannot show that the import did or did not apply/)).toBeVisible();
      await expect(card.getByText(/Not compared: .*microphones/).first()).toBeVisible();
      await noResendAnywhere(page);
      expect(await h<unknown[]>(page, "(x)=>x.done()")).toHaveLength(0);
      expect(await posts(page)).toHaveLength(1);
      await page.close();
    }, 30_000);

    it("a session that changed some other way is reported as a change of unknown cause, with no write action", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await startImport();
      await page.evaluate("window.__h.rejectPost(0)");
      await page.waitForFunction("window.__h.gets().length === 1");
      await page.evaluate("window.__h.answerGet(0, " + JSON.stringify(readRows(["venue-main~a1b2c3d4-c0", "someone-new"], ["Welcome", "Added by someone"])) + ")");
      await expect(page.getByText(/by this import or by something else/)).toBeVisible();
      await noResendAnywhere(page);
      await page.close();
    }, 30_000);

    it("a corrupt 200 body is unknown, not success: nothing closes, nothing is reported as imported", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await startImport();
      await page.evaluate("window.__h.answerRaw(0, 200, '<!doctype html><title>Gateway</title>')");
      await expect(page.getByRole("group", { name: "Unresolved import" })).toBeVisible();
      expect(await h<unknown[]>(page, "(x)=>x.done()")).toHaveLength(0);
      await page.close();
    }, 30_000);

    it("a hung request is aborted at its deadline (fake clock) and becomes unknown; a hung body too", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await startImport();
      await page.clock.fastForward(21_000);
      await expect(page.getByRole("group", { name: "Unresolved import" })).toBeVisible();
      expect((await h<{ aborted: boolean }[]>(page, "(x)=>x.posts()"))[0].aborted).toBe(true);
      await page.close();
      const page2 = await startImport();
      await page2.evaluate("window.__h.answerHungBody(0)");
      await page2.clock.fastForward(21_000);
      await expect(page2.getByRole("group", { name: "Unresolved import" })).toBeVisible();
      await page2.close();
    }, 30_000);

    it("a definite refusal returns to an editable panel with everything kept", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await startImport();
      await page.evaluate(`window.__h.answerRaw(0, 403, JSON.stringify({ok:false,error:"Not allowed to import into this event."}))`);
      await expect(page.getByText(/Not allowed to import into this event\. Nothing was imported\./)).toBeVisible();
      await expect(page.getByLabel("Pasted table")).toBeEnabled();
      await expect(page.getByLabel("Pasted table")).toHaveValue(CSV);
      await expect(page.getByRole("button", { name: "Confirm import" })).toBeVisible();
      await page.close();
    }, 30_000);

    it("closing the panel with an unresolved import reports it, and a late answer afterwards changes nothing", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await startImport();
      await page.evaluate("window.__h.rejectPost(0)");
      await page.waitForFunction("window.__h.gets().length === 1");
      await page.evaluate("window.__h.unmount()"); // the modal was closed
      const events = await h<string[]>(page, "(x)=>x.events()");
      expect(events.some((e) => e.startsWith("left:") && e.includes("still unresolved") && e.includes("not resent"))).toBe(true);
      await page.evaluate("window.__h.answerGet(0, null)"); // a late read answers
      expect(await h<unknown[]>(page, "(x)=>x.done()")).toHaveLength(0);
      expect(await posts(page)).toHaveLength(1);
      await page.close();
    }, 30_000);

    it("stop tracking never resends, keeps source and corrections, unlocks the inputs, and makes the next import a fresh deliberate acknowledgement", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await startImport();
      await page.evaluate("window.__h.rejectPost(0)");
      await page.waitForFunction("window.__h.gets().length === 1");
      await page.evaluate("window.__h.answerGet(0, null)");
      await expect(page.getByText(/Couldn.t read the session just now/)).toBeVisible();
      await page.getByRole("button", { name: "Stop tracking this import" }).click();
      await expect(page.getByText(/Stopped tracking that import\. It was not resent, and its outcome is still unknown/)).toBeVisible();
      await expect(page.getByLabel("Pasted table")).toBeEnabled();
      await expect(page.getByLabel("Pasted table")).toHaveValue("Item,Duration (min)\nWelcome,10\nTalk,20");
      expect(await posts(page)).toHaveLength(1);
      // a new import is a new task: the replace acknowledgement is unticked and Confirm is held until it is ticked again
      await expect(page.getByLabel(/I understand this replaces/)).not.toBeChecked();
      await expect(page.getByRole("button", { name: "Confirm import" })).toBeDisabled();
      await page.close();
    }, 30_000);

    it("a new session has nothing to look at: retry is blocked and the limitation is stated", async (ctx) => {
      if (skipReason) return ctx.skip();
      const page = await open();
      await paste(page, CSV);
      await page.getByRole("button", { name: /Destination session/ }).click();
      await page.getByRole("option", { name: "A new session…" }).click();
      await page.getByPlaceholder("Day 1").fill("Day 3");
      await page.getByPlaceholder("Morning").fill("Gala");
      await confirmImport(page);
      await page.evaluate("window.__h.rejectPost(0)");
      await expect(page.getByText(/server chooses its id/)).toBeVisible();
      await expect(page.getByRole("button", { name: /send the same|send again|resend|retry|continue/i })).toHaveCount(0);
      expect(await h<unknown[]>(page, "(x)=>x.gets()")).toHaveLength(0);
      await page.close();
    }, 30_000);
  });
});
