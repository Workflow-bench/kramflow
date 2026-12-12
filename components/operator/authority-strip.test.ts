import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ControlAuthorityStrip } from "./authority-strip";
import { UnresolvedCommandBanner } from "./unresolved-command-banner";
import { takeoverReason } from "./takeover-dialog";
import type { AuthorityView } from "@/lib/control-authority";
import type { Unresolved } from "@/lib/live-command-client";

const noop = () => {};
const strip = (view: AuthorityView, over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(ControlAuthorityStrip, { view, busy: false, onTakeControl: noop, onRelease: noop, onTakeOver: noop, onAsk: noop, onHandOff: noop, onDismissRequest: noop, ...over }));
const text = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;|&apos;/g, "'");

describe("authority strip: what each state says", () => {
  it("unknown is orange and says it cannot tell; it never shows green or a name", () => {
    const html = strip({ kind: "unknown", reason: "disconnected" });
    expect(html).toContain('data-authority="unknown"');
    expect(text(html)).toContain("Control status unknown");
    expect(text(html)).toContain("not receiving live updates");
    expect(html).not.toContain("status-green");
  });
  it("mine says whose device and how fresh; a late heartbeat is said out loud and not shown green", () => {
    const ok = strip({ kind: "mine", health: "healthy", ageSeconds: 4, request: null });
    expect(text(ok)).toContain("You have control");
    expect(text(ok)).toContain("This device");
    expect(text(ok)).toContain("last renewed 4s ago");
    expect(ok).toContain("status-green");
    const late = strip({ kind: "mine", health: "late", ageSeconds: 38, request: null });
    expect(text(late)).toContain("renewal is late");
    expect(late).not.toContain("text-status-green");
  });
  it("a pending request shows who asked and offers hand-over; the holder can keep control", () => {
    const html = strip({ kind: "mine", health: "healthy", ageSeconds: 2, request: { fromClientId: "op-zzzz", name: "Priya", at: "t" } });
    expect(text(html)).toContain("Priya asks for control.");
    expect(text(html)).toContain("Hand over");
    expect(text(html)).toContain("Keep control");
    expect(strip({ kind: "mine", health: "healthy", ageSeconds: 2, request: { fromClientId: "op-zzzz", name: null, at: "t" } })).toContain("Another operator asks for control.");
  });
  it("another holder: name only when bound, device always, health in words, two ways forward", () => {
    const other: AuthorityView = { kind: "other", health: "healthy", ageSeconds: 6, holderLabel: "Ravi", deviceLabel: "device abc123", nameBound: true, claimableWithoutForce: false, iRequested: false };
    const t = text(strip(other));
    expect(t).toContain("Ravi has control");
    expect(t).toContain("device abc123");
    expect(t).toContain("renewed 6s ago");
    expect(t).toContain("Ask for control");
    expect(t).toContain("Take Over…");
    const unnamed = text(strip({ ...other, holderLabel: "Another operator", nameBound: false }));
    expect(unnamed).toContain("Another operator has control");
    expect(text(strip({ ...other, health: "late", ageSeconds: 38 }))).toContain("renewal is late (38s). They may be offline.");
    expect(text(strip({ ...other, iRequested: true }))).toContain("Asked. Waiting for them");
  });
  it("a lapsed lease can be taken with one plain button and no force wording", () => {
    const t = text(strip({ kind: "other", health: "stale", ageSeconds: 80, holderLabel: "Another operator", deviceLabel: "device abc123", nameBound: false, claimableWithoutForce: true, iRequested: false }));
    expect(t).toContain("control has lapsed");
    expect(t).toContain("no renewal for 80s");
    expect(t).toContain("Take Control");
    expect(t).not.toContain("Take Over");
  });
  it("nobody and read-only keep their quiet forms; compact drops the long explanations", () => {
    expect(text(strip({ kind: "none" }))).toContain("No one has control");
    expect(text(strip({ kind: "none" }, { compact: true }))).not.toContain("Claim control so");
    expect(text(strip({ kind: "read-only", role: "editor" }))).toContain("You can watch the show but not run it (editor access).");
    expect(text(strip({ kind: "mine", health: "healthy", ageSeconds: 4, request: null }, { compact: true }))).not.toContain("This device");
  });
});

describe("unresolved command banner", () => {
  const u = (over: Partial<Unresolved> = {}): Unresolved => ({ commandId: "c", action: "next", body: {}, why: "network", at: 0, idempotent: false, looked: null, checking: false, resending: false, retryRefused: null, ...over });
  const html = (unresolved: Unresolved, canSendAgain = false) => renderToStaticMarkup(createElement(UnresolvedCommandBanner, { unresolved, canSendAgain, onCheck: noop, onSendAgain: noop, onDismiss: noop }));
  it("says it MAY have applied, that it was not sent again, and offers look / dismiss", () => {
    const t = text(html(u()));
    expect(t).toContain("Next may or may not have gone through.");
    expect(t).toContain("It was not sent again.");
    expect(t).toContain("Check");
    expect(t).toContain("I've checked");
    expect(t).not.toContain("Send the same command again");
  });
  it("offers send-again only when the server records command ids", () => {
    expect(text(html(u({ idempotent: true }), true))).toContain("Send the same command again");
  });
  it("a refused retry is described as attempt-scoped: the first attempt's result is still unknown", () => {
    const t = text(html(u({ idempotent: true, retryRefused: { code: "receipts_required", message: "x", at: 1 } }), true));
    expect(t).toContain("The retry was refused (the server can't keep a receipt right now) and wrote nothing. The first attempt's result is still unknown.");
    expect(t).not.toContain("didn't go through");
    expect(t).toContain("Send the same command again"); // still offered: support may return
  });
  it("shows what the read-only look saw, and names the cause in plain words", () => {
    const t = text(html(u({ why: "timeout", looked: { text: "The server has no record of this command.", at: 1 } })));
    expect(t).toContain("no answer in time");
    expect(t).toContain("The server has no record of this command.");
  });
});

describe("takeover reason", () => {
  it("is a preset plus an optional detail, or the person's own words for Other", () => {
    expect(takeoverReason("stopped", "")).toBe("Their device stopped responding");
    expect(takeoverReason("planned", "  swap   at 6pm ")).toBe("Planned handover: swap at 6pm");
    expect(takeoverReason("other", "")).toBe("");
    expect(takeoverReason("other", "Tablet died")).toBe("Tablet died");
  });
});
