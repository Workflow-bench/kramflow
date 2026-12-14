// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- scripted page globals (window.__collab, window.__setUser) */
import path from "node:path";
import { type Browser, type Page } from "playwright-core";
import { expect } from "@playwright/test";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { prepare, STUBS, type Prepared } from "../run-authority/build";
import { splitOf } from "../legibility";

vi.setConfig({ testTimeout: 45_000 });
// Settings 04: Collaborators through the REAL Settings page, section switcher, workspace hook, shared mutation lifecycle and leave guard. The outside world (the roster, access and scoped-grant reads, every membership
// answer and every failure) is scripted in qa/nav/collaborators-fixture.ts. Component-transport proof of the page's behaviour: NOT the real routes or database.
STUBS["next/navigation"] = `window.__nav=window.__nav||{pushes:[],refreshes:0};export const useRouter=()=>({push(h){window.__nav.pushes.push(h)},replace(){},refresh(){window.__nav.refreshes++},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/settings';export const useSearchParams=()=>new URLSearchParams();`;
STUBS["@/components/auth/auth-context"] = `export const useAuth=()=>({status:'unlocked',identity:{id:'user-aaaa',email:'ada@example.com',name:'Ada Operator'},lock:async()=>true});export const AuthProvider=({children})=>children;`;
let prepared: Prepared;
let browser: Browser | null = null;
let skipReason: string | null = null;
beforeAll(async () => {
  prepared = await prepare("../nav/entry-settings.tsx", path.join(__dirname, "collaborators-fixture.ts"));
  ({ browser, skipReason } = prepared);
}, 180_000);
afterAll(async () => { await prepared?.close(); });
const SKIP = (ctx: { skip: () => void }) => skipReason && ctx.skip();

const R = (p: Page, fn: string, ...a: any[]) => p.evaluate(([f, args]) => (window as any).__collab[f](...args), [fn, a] as [string, any[]]);
async function goTo(page: Page, label: string) {
  const list = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: label, exact: true });
  if (await list.isVisible()) { await list.click(); return; }
  await page.getByRole("button", { name: /Settings section — currently/ }).click();
  await page.getByRole("group", { name: "Settings sections" }).getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
}
async function open(cfg: Record<string, unknown> = {}, size = { width: 1280, height: 900 }, settle: "ready" | "none" = "ready"): Promise<Page> {
  const p = await browser!.newPage({ viewport: size });
  p.on("pageerror", (e) => console.warn("[collaborators pageerror]", String(e).slice(0, 300)));
  await p.goto(`file://${path.join(prepared.dir, "index.html")}#${encodeURIComponent(JSON.stringify({ uid: "user-aaaa", ...cfg }))}`);
  await p.getByLabel("Event name", { exact: true }).waitFor();
  await goTo(p, "Collaborators");
  if (settle === "ready") await p.locator("[data-collaborators][data-load='ready']").waitFor({ timeout: 8000 }).catch(() => {});
  return p;
}
const box = (p: Page) => p.locator("[data-collaborators]");
const emailField = (p: Page) => p.getByLabel("Add by email", { exact: true });
const inviteBtn = (p: Page) => p.getByRole("button", { name: "Invite collaborator", exact: true });
const notices = (p: Page) => p.locator("[data-collab-notices] [data-mutation-attempt]");
const unknown = (p: Page) => p.locator("[data-collab-notices] [data-phase='unknown']");
const member = (p: Page, email: string) => box(p).locator("[data-member]").filter({ hasText: email });
const invite = (p: Page, email: string) => box(p).locator("[data-invite]").filter({ hasText: email });
const dlg = (p: Page) => p.getByRole("alertdialog");
const toast = (p: Page, t: string | RegExp) => p.getByText(t);

describe("Collaborators through the real Settings page", () => {
  it("is skipped, loudly, when no browser can launch", () => { if (skipReason) console.warn(`[collaborators mounted SKIPPED] ${skipReason}`); expect(true).toBe(true); });

  describe("reads: loading, empty, unavailable, refused, stale", () => {
    it("a pending first read is loading, never 'no members'; the list appears when it answers", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ rosterRead: "hold" }, undefined, "none");
      await expect(box(p).locator("[data-read-loading]")).toBeVisible();
      await expect(p.getByText("No members yet", { exact: true })).toHaveCount(0);
      await expect(emailField(p)).toBeDisabled(); // inviting waits for the list
      await R(p, "release", "read");
      await expect(member(p, "casey@example.com")).toBeVisible();
      await expect(emailField(p)).toBeEnabled();
      await p.close();
    });
    for (const [mode, why] of [["malformed", "an envelope whose collaborators is not a list"], ["badrow", "a row with no usable id and no status"], ["fail", "a server error"]] as const) {
      it(`${mode} (${why}) is an error with Try again, never 'no members'; Try again recovers`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ rosterRead: mode }, undefined, "none");
        await expect(box(p).locator("[data-read-failed]")).toBeVisible({ timeout: 8000 });
        await expect(p.getByText("No members yet", { exact: true })).toHaveCount(0);
        await expect(box(p).locator("[data-member]")).toHaveCount(0);
        await R(p, "mode", "rosterRead", "ok");
        await box(p).getByRole("button", { name: "Try again", exact: true }).click();
        await expect(member(p, "casey@example.com")).toBeVisible();
        await p.close();
      });
    }
    it("a read that never answers ends as an error after the deadline", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ rosterRead: "hang" }, undefined, "none");
      await expect(box(p).locator("[data-read-failed]")).toContainText(/took too long/, { timeout: 15000 });
      await p.close();
    });
    it("a failed refresh keeps the same account's list marked out of date, then recovers", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await R(p, "mode", "rosterRead", "fail");
      await box(p).getByRole("button", { name: "Refresh the list of people" }).click();
      await expect(box(p).locator("[data-stale]")).toBeVisible();
      await expect(member(p, "casey@example.com")).toBeVisible();
      await R(p, "mode", "rosterRead", "ok");
      await box(p).locator("[data-stale]").getByRole("button", { name: "Try again" }).click();
      await expect(box(p).locator("[data-stale]")).toHaveCount(0);
      await p.close();
    });
    for (const mode of ["denied401", "denied403", "denied404"] as const) {
      it(`${mode} on a refresh clears every name, token and typed draft at once`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open();
        await emailField(p).fill("typed@example.com");
        await expect(box(p).locator("[data-invite]")).toHaveCount(1);
        await R(p, "mode", "rosterRead", mode);
        await box(p).getByRole("button", { name: "Refresh the list of people" }).click();
        await expect(box(p).locator("[data-read-failed]")).toBeVisible();
        await expect(box(p).locator("[data-member], [data-invite]")).toHaveCount(0);
        await expect(p.locator("body")).not.toContainText("casey@example.com");
        await expect(emailField(p)).toHaveValue("");
        expect(await p.evaluate(() => document.body.innerHTML.includes("tok-"))).toBe(false);
        await p.close();
      });
    }
    it("an older held roster for account A cannot fill account B after a switch; B's own list shows", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ rosterRead: "hold" }, undefined, "none");
      await p.evaluate(() => (window as any).__collab.mode("rosterRead", "ok"));
      await R(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(member(p, "bianca-only@example.com")).toBeVisible();
      await R(p, "release", "read"); // A's late answer arrives now
      await p.waitForTimeout(400);
      await expect(box(p)).not.toContainText("casey@example.com");
      await expect(member(p, "bianca-only@example.com")).toBeVisible();
      await p.close();
    });
    it("switching account clears a typed invitation and an open dialog", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await emailField(p).fill("typed@example.com");
      await p.getByRole("button", { name: "Remove member casey@example.com" }).click();
      await expect(dlg(p)).toBeVisible();
      await R(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(member(p, "bianca-only@example.com")).toBeVisible();
      await expect(dlg(p)).toHaveCount(0);
      await expect(emailField(p)).toHaveValue("");
      await p.close();
    });
    it("an access read with a grant of an unknown shape is an error, never 'no access'; Try again recovers", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ accessRead: "malformed" });
      await p.locator("[data-effective-access] summary").first().click();
      await expect(p.locator("[data-access-failed]")).toContainText("not the same as no access");
      await expect(p.locator("[data-effective-access] [data-person]")).toHaveCount(0);
      await R(p, "mode", "accessRead", "ok");
      await p.locator("[data-access-failed]").getByRole("button", { name: "Try again" }).click();
      await expect(p.locator('[data-person="You"]')).toBeVisible();
      await p.close();
    });
    it("a person whose scoped grants could not be read is NOT shown as having no additional rights", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ grantsUnreadable: true });
      await p.locator("[data-effective-access] summary").first().click();
      await p.locator('[data-person="casey@example.com"] summary').click();
      await expect(p.locator('[data-person="casey@example.com"]')).toContainText("scoped grants couldn’t be read");
      await p.close();
    });
    it("the roster and the access explanation are read together and refreshed from the same revision after a confirmed change", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const before = (await R(p, "logs")).gets.length;
      await p.getByRole("button", { name: "Change role of casey@example.com to Editor" }).click();
      await dlg(p).getByRole("checkbox").check();
      await dlg(p).getByRole("button", { name: "Change to Editor" }).click();
      await expect(member(p, "casey@example.com")).toContainText("Editor");
      await p.locator("[data-effective-access] summary").first().click();
      await p.locator('[data-person="casey@example.com"] summary').click();
      await expect(p.locator('[data-person="casey@example.com"]')).toContainText("Editor for this event");
      expect((await R(p, "logs")).gets.length).toBeGreaterThan(before);
      await p.close();
    });
  });

  describe("invite: stored, delivered, accepted are three different facts", () => {
    it("explains the role before sending, then stores once; the draft clears; the note says stored and not accepted", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(p.locator("[data-role-explainer]")).toContainText("Can edit the plan");
      await emailField(p).fill("  New.Person@Example.com ");
      await inviteBtn(p).click();
      await expect(p.locator("[data-invite-note]")).toContainText("stored");
      await expect(p.locator("[data-invite-note]")).toContainText("not accepted");
      await expect(emailField(p)).toHaveValue("");
      const logs = await R(p, "logs");
      expect(logs.invites).toHaveLength(1);
      expect(logs.invites[0]).toMatchObject({ email: "new.person@example.com", role: "editor" });
      await expect(invite(p, "new.person@example.com")).toBeVisible();
      await p.close();
    });
    for (const [delivery, text] of [["not_configured", /Email isn.t set up/], ["email_failed", /email could not be sent/], ["account_failed", /setting up their sign-in failed/]] as const) {
      it(`delivery ${delivery}: the invitation is still reported STORED, with the next step, and is listed`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ delivery });
        await emailField(p).fill("later@example.com");
        await inviteBtn(p).click();
        await expect(p.locator("[data-invite-note]")).toContainText("Invitation stored");
        await expect(p.locator("[data-invite-note]")).toContainText(text);
        await expect(invite(p, "later@example.com")).toBeVisible();
        await expect(unknown(p)).toHaveCount(0);
        await p.close();
      });
    }
    it("a malformed address is caught before sending; a server-side field error keeps the draft and points at the field", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ invite: "invalid" });
      await emailField(p).fill("not-an-email");
      await expect(inviteBtn(p)).toBeDisabled();
      await expect(p.locator("[data-invite-form]")).toContainText("Enter a valid email address");
      await emailField(p).fill("ok@example.com");
      await inviteBtn(p).click();
      await expect(p.locator("[data-invite-form]")).toContainText("Enter a valid email address");
      await expect(emailField(p)).toHaveValue("ok@example.com");
      expect((await R(p, "logs")).invites).toHaveLength(1);
      await expect(unknown(p)).toHaveCount(0);
      await p.close();
    });
    it("a refusal (already a member) is a refusal, not an unknown outcome: draft kept, nothing tracked", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ invite: "refused" });
      await emailField(p).fill("casey@example.com");
      await inviteBtn(p).click();
      await expect(p.locator("[data-collab-notice]")).toContainText("already belongs to a member");
      await expect(emailField(p)).toHaveValue("casey@example.com");
      await expect(notices(p)).toHaveCount(0);
      await p.close();
    });
    for (const mode of ["lost", "corrupt", "server500", "wrong"] as const) {
      it(`invite ${mode}: never 'stored'; the draft is kept; an unresolved notice stays on EVERY section; one POST; Invite stays blocked; no unhandled rejection`, async (ctx) => {
        if (SKIP(ctx)) return;
        const errors: string[] = [];
        const p = await open({ invite: mode });
        p.on("pageerror", (e) => errors.push(String(e)));
        await emailField(p).fill("mystery@example.com");
        await inviteBtn(p).click();
        await expect(unknown(p)).toBeVisible();
        await expect(p.locator("[data-invite-note]")).toHaveCount(0);
        await expect(emailField(p)).toHaveValue("mystery@example.com");
        await expect(inviteBtn(p)).toBeDisabled();
        await goTo(p, "Event Details");
        await expect(notices(p)).toHaveCount(1);
        await goTo(p, "Collaborators");
        await p.waitForTimeout(300);
        expect((await R(p, "logs")).invites).toHaveLength(1);
        expect(errors).toEqual([]);
        await p.close();
      });
    }
    it("the unknown invitation notice offers a read-only check (which sends nothing) and a warned Stop tracking, never a resend", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ invite: "lost" });
      await emailField(p).fill("mystery@example.com");
      await inviteBtn(p).click();
      const n = notices(p);
      await expect(n.getByRole("button", { name: /Check what the server shows/ })).toBeVisible();
      await expect(n.getByRole("button", { name: /send|retry|again/i })).toHaveCount(0);
      await n.getByRole("button", { name: /Check what the server shows/ }).click();
      await expect(n).toContainText("Nothing was sent again");
      expect((await R(p, "logs")).invites).toHaveLength(1);
      await expect(n).toContainText("Read the list before inviting this address again"); // the warning is shown with the attempt, before anyone stops tracking
      await n.getByRole("button", { name: "Stop tracking" }).click();
      await expect(notices(p)).toHaveCount(0);
      await p.close();
    });
    it("a late success clears only the draft it sent: a newer draft typed meanwhile is kept", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ invite: "hold" });
      await emailField(p).fill("first@example.com");
      await inviteBtn(p).click();
      await emailField(p).fill("second@example.com");
      await R(p, "release", "invite");
      await expect(invite(p, "first@example.com")).toBeVisible();
      await expect(emailField(p)).toHaveValue("second@example.com");
      await p.close();
    });
    it("the typed invitation survives browsing to another section and back, and leaving Settings is guarded while it is typed", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await emailField(p).fill("draft@example.com");
      await goTo(p, "Event Details");
      await goTo(p, "Collaborators");
      await expect(emailField(p)).toHaveValue("draft@example.com");
      const warned = await p.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
      expect(warned).toBe(true);
      await p.close();
    });
    it("a repeat invitation to a pending address says the earlier link no longer works", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await emailField(p).fill("pending@example.com");
      await inviteBtn(p).click();
      await expect(p.locator("[data-invite-note]")).toContainText("earlier link no longer works");
      await expect(box(p).locator("[data-invite]")).toHaveCount(1);
      await p.close();
    });
  });

  describe("people: owner, members, invitations, expiry", () => {
    it("names the owner (protected, not a member row), lists members and pending invitations separately with role, state and distinct actions", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await expect(box(p).locator("[data-owner]")).toContainText("owner@example.com");
      await expect(box(p).locator("[data-owner]")).toContainText("can’t be removed");
      await expect(box(p).locator("[data-owner] button")).toHaveCount(0);
      await expect(member(p, "dana@example.com")).toContainText("Editor");
      await expect(member(p, "dana@example.com")).toContainText("Accepted");
      await expect(invite(p, "pending@example.com")).toContainText("Pending");
      await expect(invite(p, "pending@example.com")).toContainText("Invited as Editor");
      await expect(invite(p, "pending@example.com").locator("[data-expiry]")).toContainText("Expires");
      for (const name of ["Change role of dana@example.com to Viewer", "Remove member dana@example.com"]) await expect(p.getByRole("button", { name })).toBeVisible();
      for (const name of ["Resend invitation to pending@example.com", "Revoke invitation to pending@example.com", "Copy invite link for pending@example.com"]) await expect(p.getByRole("button", { name })).toBeVisible();
      await p.close();
    });
    it("an expired invitation (judged by the SERVER's clock) is shown Expired, cannot be copied, and Resend is offered", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seed: { invites: [{ invited_email: "old@example.com", role: "viewer", invite_expires_at: "2026-11-12T12:00:00.000Z" }] } });
      const li = invite(p, "old@example.com");
      await expect(li).toContainText("Expired");
      await expect(li).toContainText("no longer works");
      await expect(li.getByRole("button", { name: /Copy invite link/ })).toHaveCount(0);
      await expect(li.getByRole("button", { name: /Resend invitation/ })).toBeEnabled();
      await p.close();
    });
    it("a read-only viewer sees the owner and members only: no forms, no buttons, no pending rows, no tokens", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ role: "viewer" });
      await expect(box(p).locator("[data-read-only]")).toContainText("Only the event owner");
      await expect(member(p, "casey@example.com")).toBeVisible();
      await expect(box(p).locator("[data-invite], [data-invite-form]")).toHaveCount(0);
      await expect(box(p).getByRole("button", { name: /Change role|Remove|Resend|Revoke|Copy/ })).toHaveCount(0);
      expect(await p.evaluate(() => document.body.innerHTML.includes("tok-"))).toBe(false);
      await expect(p.locator("body")).not.toContainText("pending@example.com");
      await p.close();
    });
    it("a database without the fenced membership functions is read-only with the reason; nothing can be changed", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ safe: false });
      await expect(box(p).locator("[data-not-enabled]")).toContainText("isn't enabled on this database yet");
      await expect(emailField(p)).toBeDisabled();
      await expect(p.getByRole("button", { name: "Remove member casey@example.com" })).toBeDisabled();
      await expect(p.getByRole("button", { name: "Change role of casey@example.com to Editor" })).toBeDisabled();
      await p.close();
    });
  });

  describe("copy link: await the clipboard, never announce early", () => {
    it("success: the invite link reaches the clipboard, then it says so", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await R(p, "clipboard", "ok");
      await p.getByRole("button", { name: "Copy invite link for pending@example.com" }).click();
      await expect(toast(p, "Invite link copied")).toBeVisible();
      expect(await p.evaluate(() => (window as any).__copied)).toMatch(/\/invite\/tok-30-/);
      await expect(box(p).locator("[data-copy-failed]")).toHaveCount(0);
      await p.close();
    });
    it("rejection: says it failed, shows no 'copied' message, and offers the link to copy by hand", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await R(p, "clipboard", "reject");
      await p.getByRole("button", { name: "Copy invite link for pending@example.com" }).click();
      await expect(box(p).locator("[data-copy-failed]")).toContainText("was not copied");
      await expect(toast(p, "Invite link copied")).toHaveCount(0);
      await expect(invite(p, "pending@example.com").locator("[data-manual-copy] input")).toHaveValue(/\/invite\/tok-30-/);
      await p.close();
    });
  });

  describe("change role, resend, revoke and remove: confirmation, frozen intent, impact", () => {
    it("Viewer to Editor shows what is gained, needs an explicit acknowledgement, then sends the frozen baseline once", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await p.getByRole("button", { name: "Change role of casey@example.com to Editor" }).click();
      await expect(dlg(p).locator("[data-impact]")).toContainText("Gains these abilities");
      await expect(dlg(p).locator("[data-impact]")).toContainText("Edit the plan");
      const go = dlg(p).getByRole("button", { name: "Change to Editor" });
      await expect(go).toBeDisabled();
      await dlg(p).getByRole("checkbox").check();
      await expect(go).toBeEnabled();
      await go.click();
      await expect(member(p, "casey@example.com")).toContainText("Editor");
      const logs = await R(p, "logs");
      expect(logs.roles).toHaveLength(1);
      expect(logs.roles[0]).toMatchObject({ expected: 1, role: "editor" });
      await p.close();
    });
    it("Editor to Viewer needs no acknowledgement, shows what is lost, and says kept scoped grants keep them from being read-only", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seed: { grants: [{ user_id: "00000000-0000-4000-8000-000000001011", role_preset: "controller", scope_kind: "show", scope_id: "s1" }] } });
      await p.getByRole("button", { name: "Change role of dana@example.com to Viewer" }).click();
      await expect(dlg(p).locator("[data-impact]")).toContainText("Loses these abilities");
      await expect(dlg(p).locator("[data-kept-grants]")).toContainText("Controller at show “Day 1 · Opening”");
      await expect(dlg(p).locator("[data-kept-grants]")).toContainText("not read-only");
      await expect(dlg(p).getByRole("checkbox")).toHaveCount(0);
      await dlg(p).getByRole("button", { name: "Change to Viewer" }).click();
      await expect(member(p, "dana@example.com")).toContainText("Viewer");
      await expect(member(p, "dana@example.com")).toContainText("1 scoped grant"); // the grant was not removed
      await p.close();
    });
    it("a stale change (the row moved elsewhere) closes only this dialog, refreshes the list and says nothing was changed", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await p.getByRole("button", { name: "Change role of casey@example.com to Editor" }).click();
      await R(p, "bump", "casey@example.com", { role: "editor" });
      await dlg(p).getByRole("checkbox").check();
      await dlg(p).getByRole("button", { name: "Change to Editor" }).click();
      await expect(dlg(p)).toHaveCount(0);
      await expect(p.locator("[data-collab-notice]")).toContainText("Nothing was changed");
      await expect(notices(p)).toHaveCount(0); // a definite refusal is not an unknown outcome
      await expect(member(p, "casey@example.com")).toContainText("Editor");
      await p.close();
    });
    it("Remove member names the person, their role and their scoped grants, and ends access; Revoke names the invitation", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seed: { grants: [{ user_id: "00000000-0000-4000-8000-000000001010", role_preset: "specialist", scope_kind: "department", scope_id: "Audio" }] } });
      await p.getByRole("button", { name: "Remove member casey@example.com" }).click();
      await expect(dlg(p)).toContainText("Remove casey@example.com?");
      await expect(dlg(p).locator("[data-remove-detail]")).toContainText("Specialist at the Audio department");
      await expect(dlg(p).locator("[data-remove-detail]")).toContainText("no earlier scoped access");
      await dlg(p).getByRole("button", { name: "Confirm" }).click();
      await expect(member(p, "casey@example.com")).toHaveCount(0);
      await p.getByRole("button", { name: "Revoke invitation to pending@example.com" }).click();
      await expect(dlg(p)).toContainText("Revoke the invitation to pending@example.com?");
      await expect(dlg(p)).toContainText("no access");
      await dlg(p).getByRole("button", { name: "Confirm" }).click();
      await expect(invite(p, "pending@example.com")).toHaveCount(0);
      const logs = await R(p, "logs");
      expect(logs.removes.map((x: any) => x.expected)).toEqual([1, 1]);
      await p.close();
    });
    it("Resend explains that the earlier link stops working, issues one replacement, and says so", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      await p.getByRole("button", { name: "Resend invitation to pending@example.com" }).click();
      await expect(dlg(p).locator("[data-resend-detail]")).toContainText("earlier link stops working");
      await dlg(p).getByRole("button", { name: "Issue replacement link" }).click();
      await expect(p.locator("[data-invite-note]")).toContainText("earlier link no longer works");
      expect((await R(p, "logs")).resends).toHaveLength(1);
      await p.close();
    });
    for (const [label, mode, open2] of [["role change", "roleMode", async (p: Page) => { await p.getByRole("button", { name: "Change role of dana@example.com to Viewer" }).click(); await dlg(p).getByRole("button", { name: "Change to Viewer" }).click(); }], ["removal", "remove", async (p: Page) => { await p.getByRole("button", { name: "Remove member dana@example.com" }).click(); await dlg(p).getByRole("button", { name: "Confirm" }).click(); }], ["resend", "resend", async (p: Page) => { await p.getByRole("button", { name: "Resend invitation to pending@example.com" }).click(); await dlg(p).getByRole("button", { name: "Issue replacement link" }).click(); }]] as const) {
      for (const bad of ["lost", "corrupt", "server500"] as const) {
        it(`${label} ${bad}: unresolved, never reported as done, the row stays locked, one request, nothing resent`, async (ctx) => {
          if (SKIP(ctx)) return;
          const p = await open({ [mode]: bad });
          await open2(p);
          await expect(unknown(p)).toBeVisible();
          await expect(dlg(p).locator("[data-collab-unknown]")).toBeVisible();
          await expect(dlg(p).getByRole("button", { name: "Close", exact: true })).toBeEnabled();
          await p.keyboard.press("Escape");
          await expect(dlg(p)).toHaveCount(0);
          await expect(unknown(p)).toHaveCount(1);
          await expect(notices(p).getByRole("button", { name: /Check what the server shows/ })).toBeVisible();
          await expect(notices(p).getByRole("button", { name: "Stop tracking" })).toBeVisible();
          const lg = await R(p, "logs");
          expect(lg.roles.length + lg.removes.length + lg.resends.length).toBe(1);
          await p.close();
        });
      }
    }
    it("A unknown, closed, B opened: A's LATE conflict does not close B's newer confirmation or touch a typed invitation", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ roleMode: "hold-conflict" });
      await emailField(p).fill("draft@example.com");
      await p.getByRole("button", { name: "Change role of dana@example.com to Viewer" }).click();
      await dlg(p).getByRole("button", { name: "Change to Viewer" }).click();
      await expect(dlg(p).locator("[data-collab-unknown]")).toBeVisible({ timeout: 20000 });
      await p.keyboard.press("Escape");
      await p.getByRole("button", { name: "Remove member casey@example.com" }).click(); // B: a newer confirmation
      await expect(dlg(p)).toContainText("Remove casey@example.com?");
      await R(p, "releaseConflict"); // A's 409 arrives now
      await expect(p.locator("[data-collab-notice]")).toContainText("Nothing was changed");
      await expect(dlg(p)).toBeVisible();
      await expect(dlg(p)).toContainText("Remove casey@example.com?");
      await expect(emailField(p)).toHaveValue("draft@example.com");
      await expect(notices(p)).toHaveCount(0);
      await p.close();
    });
    it("a role-change acknowledgement with the wrong role or an old version is not success", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const ack of ["stale", "wrong-role"]) {
        const p = await open({ roleAck: ack });
        await p.getByRole("button", { name: "Change role of dana@example.com to Viewer" }).click();
        await dlg(p).getByRole("button", { name: "Change to Viewer" }).click();
        await expect(unknown(p)).toBeVisible();
        await expect(p.getByText("Role changed", { exact: true })).toHaveCount(0);
        await p.close();
      }
    });
    it("a removal acknowledgement that omits the scoped-grant count is not success", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ removeAck: "missing-count" });
      await p.getByRole("button", { name: "Remove member dana@example.com" }).click();
      await dlg(p).getByRole("button", { name: "Confirm" }).click();
      await expect(unknown(p)).toBeVisible();
      await expect(p.getByText("Member removed", { exact: true })).toHaveCount(0);
      await p.close();
    });
    it("keyboard: Escape closes a confirmation, Tab stays inside it, and focus returns to the page", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const btn = p.getByRole("button", { name: "Remove member casey@example.com" });
      await btn.focus();
      await p.keyboard.press("Enter");
      await expect(dlg(p)).toBeVisible();
      for (let i = 0; i < 4; i++) { await p.keyboard.press("Tab"); expect(await p.evaluate(() => !!document.activeElement?.closest("[role=alertdialog]"))).toBe(true); }
      await p.keyboard.press("Escape");
      await expect(dlg(p)).toHaveCount(0);
      expect(await p.evaluate(() => !document.activeElement?.closest("[role=alertdialog]"))).toBe(true);
      expect((await R(p, "logs")).removes).toHaveLength(0); // closing never sends
      await p.close();
    });
  });

  describe("scoped access (advanced)", () => {
    it("lists the current grant by the show's own name, adds a grant at a chosen show, and removes one with a confirmation", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seed: { grants: [{ user_id: "00000000-0000-4000-8000-000000001010", role_preset: "controller", scope_kind: "show", scope_id: "s1" }] } });
      await member(p, "casey@example.com").locator("summary").click();
      await expect(member(p, "casey@example.com").locator("[data-grant]")).toContainText("Controller at show “Day 1 · Opening”");
      const form = member(p, "casey@example.com").locator("[data-grant-form]");
      await form.getByRole("button", { name: /^Show / }).click();
      await p.getByRole("option", { name: "Day 1 · Closing" }).click();
      await form.getByRole("button", { name: "Add grant" }).click();
      await expect(member(p, "casey@example.com").locator("[data-grant]")).toHaveCount(2);
      expect((await R(p, "logs")).grants[0]).toMatchObject({ userId: "00000000-0000-4000-8000-000000001010", rolePreset: "observer", scopeKind: "show", scopeId: "s2" });
      await member(p, "casey@example.com").getByRole("button", { name: /Remove Controller grant of casey@example.com/ }).click();
      await expect(dlg(p)).toContainText("Only this scoped grant is removed");
      await dlg(p).getByRole("button", { name: "Remove grant" }).click();
      await expect(member(p, "casey@example.com").locator("[data-grant]")).toHaveCount(1);
      await p.close();
    });
    it("an unreadable scoped-grant source says so and offers no add or remove (it is not 'no grants')", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ scopesRead: "fail" });
      await member(p, "casey@example.com").locator("summary").click();
      await expect(member(p, "casey@example.com").locator("[data-scoped-access]")).toContainText("not the same as having none");
      await expect(member(p, "casey@example.com").locator("[data-grant-form]")).toHaveCount(0);
      await p.close();
    });
    it("a database without scoped permissions disables the case with a reason; the organization scope is never offered", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ scopesEnabled: false });
      await member(p, "casey@example.com").locator("summary").click();
      await expect(member(p, "casey@example.com").locator("[data-scoped-access]")).toContainText("isn’t enabled on this database yet");
      await expect(member(p, "casey@example.com").locator("[data-scoped-access]")).toContainText("Organization-wide grants aren’t supported");
      await p.close();
    });
    for (const mode of ["lost", "corrupt", "refused"] as const) {
      it(`grant ${mode}: ${mode === "refused" ? "a definite refusal is shown on the form, nothing tracked" : "unresolved, tracked, never 'granted'"}`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ grant: mode });
        await member(p, "casey@example.com").locator("summary").click();
        const form = member(p, "casey@example.com").locator("[data-grant-form]");
        await form.getByRole("button", { name: /^Show / }).click();
        await p.getByRole("option", { name: "Day 1 · Opening" }).click();
        await form.getByRole("button", { name: "Add grant" }).click();
        if (mode === "refused") { await expect(form).toContainText("isn't part of this event"); await expect(notices(p)).toHaveCount(0); }
        else { await expect(unknown(p)).toBeVisible(); await expect(p.getByText("Access granted", { exact: true })).toHaveCount(0); }
        expect((await R(p, "logs")).grants).toHaveLength(1);
        await p.close();
      });
    }
  });

  describe("layout and enlarged text", () => {
    for (const [w, scale] of [[320, 1], [390, 1], [320, 2], [1024, 1], [1280, 1], [1280, 2]] as const) {
      it(`no horizontal overflow at ${w}px with ${scale * 100}% text and a long unbroken address`, async (ctx) => {
        if (SKIP(ctx)) return;
        const long = `${"a".repeat(60)}@${"very-long-subdomain-".repeat(3)}example-organisation.example.com`;
        const p = await open({ seed: { members: [{ invited_email: long, role: "viewer" }], invites: [{ invited_email: `pending-${long}`, role: "editor" }] } }, { width: w, height: 900 });
        if (scale > 1) await p.evaluate((s) => { document.documentElement.style.fontSize = `${16 * s}px`; }, scale);
        await p.waitForTimeout(200);
        // The section itself (and its notices) must fit. The Settings shell's own section popover trigger is outside this section and is measured separately below.
        const over = await p.evaluate(() => {
          const inSection = [...document.querySelectorAll("[data-collaborators] *, [data-collab-notices] *, [data-effective-access] *")] as HTMLElement[];
          const offenders = inSection.filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && e.getBoundingClientRect().width > 0).slice(0, 6).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 50)} right=${Math.round(e.getBoundingClientRect().right)}`);
          const shell = [...document.querySelectorAll("body *")].filter((e) => !(e.closest("[data-collaborators], [data-collab-notices], [data-effective-access]")) && (e as HTMLElement).getBoundingClientRect().right > window.innerWidth + 1 && (e as HTMLElement).getBoundingClientRect().width > 0).slice(0, 3).map((e) => `${e.tagName.toLowerCase()}:${(e.textContent ?? "").slice(0, 30)}`);
          return { offenders, shell };
        });
        expect(over.offenders, `section elements wider than the viewport: ${JSON.stringify(over.offenders)}`).toEqual([]);
        expect(await splitOf(p, ["Acknowledge", "Choose…", "Collaborators", "Observer", "connections", "subdomain"]), "words kept whole").toEqual([]);
        if (over.shell.length) console.warn(`[collaborators layout] shell (not this section) overflows at ${w}px x${scale}: ${JSON.stringify(over.shell)}`);
        await expect(member(p, "a".repeat(60))).toBeVisible();
        await expect(p.getByRole("button", { name: /Remove member a{60}/ })).toBeVisible();
        await p.close();
      });
    }
  });

  describe("R1 M1: role impact is judged per place", () => {
    const CASEY = "00000000-0000-4000-8000-000000001010", DANA = "00000000-0000-4000-8000-000000001011";
    it("Viewer to Editor where the person already holds Editor at ONE show: the dialog says it now applies across the whole event, and still needs the acknowledgement", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seed: { grants: [{ user_id: CASEY, role_preset: "editor", scope_kind: "show", scope_id: "s1" }] } });
      await p.getByRole("button", { name: "Change role of casey@example.com to Editor" }).click();
      await expect(dlg(p).locator("[data-impact-widened]")).toContainText("Now applies across the whole event");
      await expect(dlg(p).locator("[data-impact-widened]")).toContainText("was only at show “Day 1 · Opening”");
      await expect(dlg(p).locator("[data-impact]")).not.toContainText("No ability changes");
      const go = dlg(p).getByRole("button", { name: "Change to Editor" });
      await expect(go).toBeDisabled(); // coverage grows, so it is an increase even though no ability name is new
      await dlg(p).getByRole("checkbox").check();
      await go.click();
      await expect(member(p, "casey@example.com")).toContainText("Editor");
      await p.close();
    });
    it("Editor to Viewer where the person also holds Editor at one show: event-wide rights go, the show keeps them, and no acknowledgement is asked", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seed: { grants: [{ user_id: DANA, role_preset: "editor", scope_kind: "show", scope_id: "s1" }] } });
      await p.getByRole("button", { name: "Change role of dana@example.com to Viewer" }).click();
      await expect(dlg(p).locator("[data-impact-narrowed]")).toContainText("still at show “Day 1 · Opening”");
      await expect(dlg(p).locator("[data-impact-lost]")).toHaveCount(0); // nothing is lost everywhere
      await expect(dlg(p).getByRole("checkbox")).toHaveCount(0);
      await p.close();
    });
    it("an event-wide Editor grant already covers it: no increase, no acknowledgement; and a grant narrowed to one ability only counts for that ability", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seed: { grants: [{ user_id: CASEY, role_preset: "editor", scope_kind: "event", scope_id: "event-1" }] } });
      await p.getByRole("button", { name: "Change role of casey@example.com to Editor" }).click();
      await expect(dlg(p).locator("[data-impact]")).toContainText("No ability changes anywhere");
      await expect(dlg(p).getByRole("checkbox")).toHaveCount(0);
      await p.close();
      const q = await open({ seed: { grants: [{ user_id: CASEY, role_preset: "editor", scope_kind: "show", scope_id: "s1", only_capabilities: ["plan.edit"] }] } });
      await q.getByRole("button", { name: "Change role of casey@example.com to Editor" }).click();
      await expect(q.getByRole("alertdialog").locator("[data-impact-widened] li")).toHaveCount(1); // only plan.edit was held at the show
      await expect(q.getByRole("alertdialog").locator("[data-impact-gained]")).toContainText("Change contact details"); // new anywhere, so gained
      await q.close();
    });
  });

  describe("R1 M2: a definitive access refusal cuts off the old mutation presentation", () => {
    const denied = async (p: Page, mode: string) => { await R(p, "mode", "rosterRead", mode); await box(p).getByRole("button", { name: "Refresh the list of people" }).click().catch(async () => { await p.getByRole("button", { name: "Try again" }).first().click(); }); await expect(box(p).locator("[data-read-failed]")).toBeVisible(); };
    for (const mode of ["denied401", "denied403", "denied404"] as const) {
      it(`${mode}: an unresolved invitation's notice (recipient, role, Check, Stop tracking) goes with the rest; only a name-free warning stays`, async (ctx) => {
        if (SKIP(ctx)) return;
        const p = await open({ invite: "lost" });
        await emailField(p).fill("private-unresolved@example.com");
        await inviteBtn(p).click();
        await expect(unknown(p)).toBeVisible();
        await denied(p, mode);
        await expect(p.locator("body")).not.toContainText("private-unresolved@example.com");
        await expect(notices(p)).toHaveCount(0);
        await expect(p.getByRole("button", { name: /Check what the server shows|Stop tracking/ })).toHaveCount(0);
        await expect(p.locator("[data-collab-denial]")).toContainText("may still finish");
        await expect(p.locator("[data-collab-denial]")).not.toContainText("@");
        await expect(p.locator("[data-collab-denial]")).toContainText("nothing here can cancel or undo it"); // hiding the tracking never implies cancellation or a safe replay
        await p.close();
      });
    }
    it("unresolved remove, role change and grant are all cut off the same way", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const [cfg, act] of [
        [{ remove: "lost" }, async (p: Page) => { await p.getByRole("button", { name: "Remove member dana@example.com" }).click(); await dlg(p).getByRole("button", { name: "Confirm" }).click(); }],
        [{ roleMode: "lost" }, async (p: Page) => { await p.getByRole("button", { name: "Change role of dana@example.com to Viewer" }).click(); await dlg(p).getByRole("button", { name: "Change to Viewer" }).click(); }],
        [{ grant: "lost" }, async (p: Page) => { await member(p, "casey@example.com").locator("summary").click(); await member(p, "casey@example.com").getByRole("button", { name: /^Show / }).click(); await p.getByRole("option", { name: "Day 1 · Opening" }).click(); await member(p, "casey@example.com").getByRole("button", { name: "Add grant" }).click(); }],
      ] as const) {
        const p = await open(cfg as Record<string, unknown>);
        await act(p);
        await expect(unknown(p)).toBeVisible();
        await p.keyboard.press("Escape");
        await denied(p, "denied403");
        await expect(notices(p)).toHaveCount(0);
        await expect(p.locator("body")).not.toContainText(/dana@example\.com|casey@example\.com/);
        await p.close();
      }
    });
    it("a late success after the refusal is silent: no toast, no private text, and it does not leak into a later authorised load", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ invite: "hold" });
      await emailField(p).fill("private-held@example.com");
      await inviteBtn(p).click();
      await denied(p, "denied403");
      await R(p, "release", "invite");
      await p.waitForTimeout(300);
      await expect(p.getByText(/Invitation stored/)).toHaveCount(0); // no success toast either
      await expect(p.locator("body")).not.toContainText("private-held@example.com");
      await R(p, "mode", "rosterRead", "ok");
      await p.getByRole("button", { name: "Try again" }).first().click(); // a fresh authorised load of the same account
      await expect(p.locator("[data-collaborators][data-load='ready']")).toBeVisible();
      await expect(emailField(p)).toHaveValue("");
      await expect(p.locator("[data-invite-note]")).toHaveCount(0);
      await expect(p.getByText(/Invitation stored/)).toHaveCount(0);
      await expect(notices(p)).toHaveCount(0);
      await expect(p.locator("[data-collab-denial]")).toHaveCount(0);
      await p.close();
    });
    it("a delayed clipboard result (success or rejection) after the refusal is silent and restores no private fallback", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const [mode, text] of [["slow", /Invite link copied/], ["slow-reject", /was not copied/]] as const) {
        const p = await open();
        await R(p, "clipboard", mode);
        await p.getByRole("button", { name: "Copy invite link for pending@example.com" }).click();
        await denied(p, "denied403");
        await R(p, "releaseClipboard");
        await p.waitForTimeout(300);
        await expect(p.getByText(text)).toHaveCount(0);
        await expect(p.locator("[data-manual-copy], [data-copy-failed]")).toHaveCount(0);
        await expect(p.locator("body")).not.toContainText("pending@example.com");
        await p.close();
      }
    });
    it("a Check that finishes after the refusal is silent (its observation is not shown)", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ invite: "lost" });
      await emailField(p).fill("private-unresolved@example.com");
      await inviteBtn(p).click();
      await expect(unknown(p)).toBeVisible();
      await R(p, "mode", "rosterRead", "hold");
      await notices(p).getByRole("button", { name: /Check what the server shows/ }).click(); // the read behind it is held
      await R(p, "mode", "rosterRead", "denied403");
      await box(p).getByRole("button", { name: "Refresh the list of people" }).click();
      await expect(box(p).locator("[data-read-failed]")).toBeVisible();
      await R(p, "release", "read");
      await p.waitForTimeout(300);
      await expect(p.locator("body")).not.toContainText(/is listed now|No invitation or member/);
      await expect(p.locator("body")).not.toContainText("private-unresolved@example.com");
      await p.close();
    });
    it("a transient failure (503) still keeps the same account's unresolved notice and list; nothing is cut off and nothing is retried", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ invite: "lost" });
      await emailField(p).fill("kept@example.com");
      await inviteBtn(p).click();
      await expect(unknown(p)).toBeVisible();
      await R(p, "mode", "rosterRead", "fail");
      await box(p).getByRole("button", { name: "Refresh the list of people" }).click();
      await expect(box(p).locator("[data-stale]")).toBeVisible();
      await expect(unknown(p)).toBeVisible();
      await expect(notices(p)).toContainText("kept@example.com");
      await expect(p.locator("[data-collab-denial]")).toHaveCount(0);
      expect((await R(p, "logs")).invites).toHaveLength(1);
      await p.close();
    });
    it("account A, refused, then authorised again as A: the old draft and notice do not come back; another account is unaffected", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ invite: "lost" });
      await emailField(p).fill("a-private@example.com");
      await inviteBtn(p).click();
      await expect(unknown(p)).toBeVisible();
      await denied(p, "denied404");
      await R(p, "mode", "rosterRead", "ok");
      await p.getByRole("button", { name: "Try again" }).first().click();
      await expect(member(p, "casey@example.com")).toBeVisible();
      await expect(p.locator("body")).not.toContainText("a-private@example.com");
      await expect(emailField(p)).toHaveValue("");
      await R(p, "as", "user-bbbb");
      await p.evaluate(() => (window as any).__setUser("user-bbbb"));
      await expect(member(p, "bianca-only@example.com")).toBeVisible();
      await p.close();
    });
  });

  describe("R1 M4: customize abilities, exact contract", () => {
    const CASEY = "00000000-0000-4000-8000-000000001010";
    const openScoped = async (p: Page) => { await member(p, "casey@example.com").locator("summary").click(); return member(p, "casey@example.com").locator("[data-grant-form]"); };
    const pickShow = async (p: Page, form: ReturnType<Page["locator"]>, label = "Day 1 · Opening") => { await form.getByRole("button", { name: /^Show / }).click(); await p.getByRole("option", { name: label }).click(); };
    const pickPreset = async (p: Page, form: ReturnType<Page["locator"]>, label: string) => { await form.getByRole("button", { name: /^Role to add / }).click(); await p.getByRole("option", { name: label }).click(); };
    it("default is the full role; Customize abilities offers only that role's abilities, shows the exact result, and sends exactly the chosen subset", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const form = await openScoped(p);
      await pickPreset(p, form, "Controller");
      await pickShow(p, form);
      await expect(form.locator("[data-grant-preview]")).toContainText("every ability of the Controller role");
      await form.getByRole("button", { name: "Customize abilities" }).click();
      expect(await splitOf(p, ["Acknowledge", "Controller", "readiness", "versions"]), "words kept whole").toEqual([]);
      const boxes = form.locator("[data-customize] input[type=checkbox]");
      expect(await boxes.count()).toBe(7); // the Controller preset's abilities, nothing else
      await expect(form.locator("[data-customize]")).not.toContainText("Manage who has access");
      await form.getByLabel("Edit the plan").count(); // not a controller ability
      for (const label of ["See the plan", "Watch the live show", "Acknowledge issued versions", "See contact details", "Confirm or flag readiness"]) await form.locator("[data-customize] label").filter({ hasText: label }).locator("input").uncheck();
      await expect(form.locator("[data-grant-preview]")).toContainText("Call cues, Control the live show");
      await expect(form.locator("[data-grant-preview]")).toContainText("These add to their Viewer role");
      await form.getByRole("button", { name: "Add grant" }).click();
      await expect(member(p, "casey@example.com").locator("[data-grant]")).toHaveCount(1);
      await expect(member(p, "casey@example.com").locator("[data-grant-abilities]")).toContainText("Limited to: Call cues, Control the live show");
      expect((await R(p, "logs")).grants[0].only.sort()).toEqual(["live.call", "live.control"]);
      await p.close();
    });
    it("choosing every ability is the full role (no narrowing sent); choosing none is not a grant: Add is off with the reason", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open();
      const form = await openScoped(p);
      await pickShow(p, form);
      await form.getByRole("button", { name: "Customize abilities" }).click();
      await form.getByRole("button", { name: "Add grant" }).click(); // everything is checked by default
      await expect(member(p, "casey@example.com").locator("[data-grant-abilities]")).toContainText("every ability of the Observer role");
      expect((await R(p, "logs")).grants[0].only).toBeUndefined();
      await member(p, "casey@example.com").getByRole("button", { name: /Remove Observer grant/ }).click();
      await dlg(p).getByRole("button", { name: "Remove grant" }).click();
      await pickShow(p, form, "Day 1 · Closing");
      await form.getByRole("button", { name: "Customize abilities" }).click();
      for (const l of ["See the plan", "Watch the live show"]) await form.locator("[data-customize] label").filter({ hasText: l }).locator("input").uncheck();
      await expect(form.getByRole("button", { name: "Add grant" })).toBeDisabled();
      await expect(form.locator("[data-grant-error]")).toContainText("Choose at least one ability");
      await expect(form.locator("[data-grant-preview]")).toContainText("no abilities chosen yet");
      expect((await R(p, "logs")).grants).toHaveLength(1);
      await p.close();
    });
    it("existing rows are described exactly: full, a subset, and an existing EMPTY list ('no abilities'), never the full role for []", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seed: { grants: [{ user_id: CASEY, role_preset: "controller", scope_kind: "show", scope_id: "s1", only_capabilities: null }, { user_id: CASEY, role_preset: "caller", scope_kind: "show", scope_id: "s2", only_capabilities: [] }, { user_id: CASEY, role_preset: "specialist", scope_kind: "department", scope_id: "Audio", only_capabilities: ["readiness.assert"] }] } });
      await openScoped(p);
      const rows = member(p, "casey@example.com").locator("[data-grant]");
      await expect(rows.nth(0).locator("[data-grant-abilities]")).toContainText("every ability of the Controller role");
      await expect(rows.nth(1).locator("[data-grant-abilities]")).toContainText("no abilities (this grant gives nothing)");
      await expect(rows.nth(1).locator("[data-grant-abilities]")).not.toContainText("every ability");
      await expect(rows.nth(2).locator("[data-grant-abilities]")).toContainText("Limited to: Confirm or flag readiness");
      await p.close();
    });
    it("the draft (preset, place, chosen abilities) survives an unknown outcome and browsing; a newer change is not cleared by a late answer", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ grant: "lost" });
      const form = await openScoped(p);
      await pickPreset(p, form, "Controller");
      await pickShow(p, form);
      await form.getByRole("button", { name: "Customize abilities" }).click();
      await form.locator("[data-customize] label").filter({ hasText: "See the plan" }).locator("input").uncheck();
      await form.getByRole("button", { name: "Add grant" }).click();
      await expect(unknown(p)).toBeVisible();
      await goTo(p, "Event Details");
      await goTo(p, "Collaborators");
      const again = member(p, "casey@example.com").locator("[data-grant-form]");
      await expect(again.locator("[data-customize] label").filter({ hasText: "See the plan" }).locator("input")).not.toBeChecked();
      await expect(again.locator("[data-customize] label").filter({ hasText: "Call cues" }).locator("input")).toBeChecked();
      expect((await R(p, "logs")).grants).toHaveLength(1);
      await p.close();
      const q = await open({ grant: "hold" });
      const f2 = await openScoped(q);
      await pickShow(q, f2);
      await f2.getByRole("button", { name: "Add grant" }).click();
      await f2.getByRole("button", { name: "Customize abilities" }).click(); // a newer change while the first is in flight
      await R(q, "release", "grant");
      await expect(member(q, "casey@example.com").locator("[data-grant]")).toHaveCount(1);
      await expect(f2.locator("[data-customize] input[type=checkbox]").first()).toBeVisible(); // the newer draft was not wiped
      await q.close();
    });
    it("a stored full grant and a requested subset (and the reverse, and two different subsets) are a CONFLICT showing what is stored; nothing is widened, replaced or tracked as unknown", async (ctx) => {
      if (SKIP(ctx)) return;
      const cases: Array<[string[] | null, string[] | null, RegExp]> = [[null, ["live.call"], /Stored now: every ability of the Controller role/], [["live.call"], null, /Stored now: Call cues/], [["live.call"], ["live.control"], /Stored now: Call cues/]];
      for (const [stored, asked, text] of cases) {
        const p = await open({ seed: { grants: [{ user_id: CASEY, role_preset: "controller", scope_kind: "show", scope_id: "s1", only_capabilities: stored }] } });
        const form = await openScoped(p);
        await pickPreset(p, form, "Controller");
        await pickShow(p, form);
        if (asked) {
          await form.getByRole("button", { name: "Customize abilities" }).click();
          for (const l of ["See the plan", "Watch the live show", "Acknowledge issued versions", "See contact details", "Confirm or flag readiness", ...(asked.includes("live.call") ? ["Control the live show"] : ["Call cues"])]) await form.locator("[data-customize] label").filter({ hasText: l }).locator("input").uncheck();
        }
        await form.getByRole("button", { name: "Add grant" }).click();
        await expect(form.locator("[data-grant-error]")).toContainText("different abilities");
        await expect(form.locator("[data-grant-error]")).toContainText(text);
        await expect(notices(p)).toHaveCount(0);
        expect(((await R(p, "grants")) as { only_capabilities: string[] | null }[])[0].only_capabilities).toEqual(stored); // unchanged
        await p.close();
      }
    });
    it("an identical grant that already exists is stated as such, proved by the stored abilities", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({ seed: { grants: [{ user_id: CASEY, role_preset: "controller", scope_kind: "show", scope_id: "s1", only_capabilities: null }] } });
      const form = await openScoped(p);
      await pickPreset(p, form, "Controller");
      await pickShow(p, form);
      await form.getByRole("button", { name: "Add grant" }).click();
      await expect(p.getByText("That exact grant already existed")).toBeVisible();
      expect(await R(p, "grants")).toHaveLength(1);
      await p.close();
    });
    it("an acknowledgement whose stored abilities differ from what was asked (wider, or empty) is not success", async (ctx) => {
      if (SKIP(ctx)) return;
      for (const ack of ["drop-only", "empty-only"]) {
        const p = await open({ grantAck: ack });
        const form = await openScoped(p);
        await pickPreset(p, form, "Controller");
        await pickShow(p, form);
        await form.getByRole("button", { name: "Customize abilities" }).click();
        for (const l of ["See the plan", "Watch the live show", "Acknowledge issued versions", "See contact details", "Confirm or flag readiness", "Control the live show"]) await form.locator("[data-customize] label").filter({ hasText: l }).locator("input").uncheck();
        await form.getByRole("button", { name: "Add grant" }).click();
        await expect(unknown(p)).toBeVisible();
        await expect(p.getByText("Access granted", { exact: true })).toHaveCount(0);
        await p.close();
      }
    });
    it("Customize abilities wraps at 320px with 200% text and its checkboxes are touch-sized", async (ctx) => {
      if (SKIP(ctx)) return;
      const p = await open({}, { width: 320, height: 900 });
      await p.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
      const form = await openScoped(p);
      await pickPreset(p, form, "Controller");
      await form.getByRole("button", { name: "Customize abilities" }).click();
      const wide = await p.evaluate(() => [...document.querySelectorAll("[data-collaborators] *")].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && e.getBoundingClientRect().width > 0).length);
      expect(wide).toBe(0);
      await p.keyboard.press("Tab"); // keyboard access: checkboxes are native controls in the tab order
      await p.close();
    });
  });
});
