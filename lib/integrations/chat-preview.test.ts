import { describe, expect, it } from "vitest";
import { buildChatPreview } from "./chat-preview-build";
import { BEFORE_DELIVERY, CHAT_KINDS, STATE_EXAMPLES, parseChatPreview, sampleText, technicalText, type ChatBundle } from "./chat-preview";

const APP = "https://app.example.com";
const good = () => JSON.parse(JSON.stringify(buildChatPreview("e1", APP, Date.UTC(2026, 10, 24, 12)))) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const parse = (x: unknown, origin?: string) => parseChatPreview(x, "e1", origin).kind;

describe("chat preview contract (Settings 09 / U01-U03)", () => {
  it("accepts the built answer and exposes each supported example kind once", () => {
    const p = parseChatPreview(good(), "e1", APP);
    expect(p.kind).toBe("ok");
    if (p.kind !== "ok") return;
    expect(p.preview.bundles.map((b) => b.kind)).toEqual(CHAT_KINDS.map((k) => k.kind));
    expect(p.preview.capturedAtMs).toBe(Date.UTC(2026, 10, 24, 12));
    expect(p.preview.bundles.every((b) => b.available)).toBe(true);
  });
  it("refuses a body with a missing, renamed or mistyped part instead of defaulting it", () => {
    const base = good();
    const cuts: [string, (j: Record<string, any>) => void][] = [ // eslint-disable-line @typescript-eslint/no-explicit-any
      ["no bundles", (j) => delete j.bundles], ["empty bundles", (j) => { j.bundles = []; }], ["bundles object", (j) => { j.bundles = {}; }], ["no schema", (j) => delete j.schema], ["wrong schema", (j) => { j.schema = "x"; }],
      ["no version", (j) => delete j.version], ["version 2", (j) => { j.version = 2; }], ["no sample", (j) => delete j.sample], ["sample false", (j) => { j.sample = false; }], ["sample string", (j) => { j.sample = "true"; }],
      ["no event", (j) => delete j.eventId], ["other event", (j) => { j.eventId = "e2"; }], ["no time", (j) => delete j.capturedAt], ["bad time", (j) => { j.capturedAt = "yesterday"; }], ["zero time", (j) => { j.capturedAt = "1970-01-01T00:00:00Z"; }],
      ["no delivery", (j) => delete j.delivery], ["sender missing", (j) => delete j.delivery.senderConnected], ["email missing", (j) => delete j.delivery.emailSupported], ["sender string", (j) => { j.delivery.senderConnected = "false"; }],
      ["ok false", (j) => { j.ok = false; }], ["duplicate kind", (j) => { j.bundles[1] = j.bundles[0]; }], ["missing kind", (j) => { j.bundles.pop(); }], ["extra kind", (j) => { j.bundles.push(j.bundles[0]); }],
      ["unknown kind", (j) => { j.bundles[0].kind = "other"; }], ["no subject", (j) => delete j.bundles[0].subject], ["no slack", (j) => delete j.bundles[0].slack], ["no teams", (j) => delete j.bundles[0].teams], ["blocks object", (j) => { j.bundles[0].slack.blocks = {}; }],
      ["bad key", (j) => { j.bundles[0].dedupeKey = "abc"; }], ["no link", (j) => delete j.bundles[0].link], ["available missing", (j) => delete j.bundles[0].available], ["unavailable without reason", (j) => { j.bundles[0] = { kind: "plan-issued", label: "Plan issued", available: false }; }],
    ];
    for (const [name, f] of cuts) { const j = JSON.parse(JSON.stringify(base)); f(j); expect(parse(j), name).toBe("invalid"); }
    for (const x of [null, undefined, 3, "x", [], { ok: true }]) expect(parse(x)).toBe("invalid");
  });
  it("does not call a contradictory sender or email answer OFF: it is unexpected, never ready", () => {
    const a = good(); a.delivery.senderConnected = true;
    const b = good(); b.delivery.emailSupported = true;
    expect(parseChatPreview(a, "e1").kind).toBe("unexpected");
    expect(parseChatPreview(b, "e1").kind).toBe("unexpected");
  });
  it("refuses a record link that is external, another event's, the wrong page for the kind, or on another origin", () => {
    for (const link of ["https://outside.invalid/e/e1/operator/cue-sheet", "https://app.example.com/e/e2/operator/cue-sheet", "https://app.example.com/e/e1/plan", "https://app.example.com/e/e1/readiness", "javascript:alert(1)", "https://u:p@app.example.com/e/e1/operator/cue-sheet", "https://app.example.com/e/e1/operator/cue-sheet?x=1"]) {
      const j = good(); const b = j.bundles[0]; b.link = link;
      b.slack.blocks[2].elements[0].url = link; b.teams.attachments[0].content.actions[0].url = link;
      expect(parse(j, APP), link).toBe("invalid"); // the page passes its own http(s) origin; without one (a file:// harness) only structure and event are checkable
    }
    expect(parse(good(), "https://other.example.com")).toBe("invalid");
    expect(parse(good(), APP)).toBe("ok");
  });
  it("refuses unsanitized text and payloads that disagree with the text shown", () => {
    const leak = good(); leak.bundles[0].subject = "Call lead@example.com"; expect(parse(leak)).toBe("invalid");
    const raw = good(); raw.bundles[0].summary = "Visit https://evil.example now"; expect(parse(raw)).toBe("invalid");
    const slack = good(); slack.bundles[0].slack.text = "different"; expect(parse(slack)).toBe("invalid");
    const teams = good(); teams.bundles[0].teams.attachments[0].content.body[0].text = "different"; expect(parse(teams)).toBe("invalid");
    const mention = good(); mention.bundles[0].slack.blocks[0].text.text = "<!channel>"; expect(parse(mention)).toBe("invalid");
  });
  it("shows and copies ONE sanitized bundle: sample text and technical export come from the same fields", () => {
    const p = parseChatPreview(good(), "e1", APP);
    if (p.kind !== "ok") throw new Error("expected ok");
    const b = p.preview.bundles[0] as Extract<ChatBundle, { available: true }>;
    expect(sampleText(b)).toBe(`${b.subject}\n${b.summary}\n${b.linkLabel}: ${b.link}`);
    const slack = JSON.parse(technicalText(b, "slack")), teams = JSON.parse(technicalText(b, "teams"));
    expect(slack.payload).toEqual(b.slack); expect(teams.payload).toEqual(b.teams);
    expect(slack.localIdentityKey).toBe(b.dedupeKey);
    for (const t of [sampleText(b), technicalText(b, "slack"), technicalText(b, "teams")]) { expect(t).not.toContain("sm@example.com"); expect(t).not.toContain("555 010"); }
  });
  it("makes no delivery promise: no exactly-once, no retry guarantee, accepted is not read, unknown is not safe to resend", () => {
    const all = JSON.stringify([STATE_EXAMPLES, BEFORE_DELIVERY]).toLowerCase();
    for (const bad of ["sent once", "will be tried again", "exactly once", "will not be tried again", "retried"]) expect(all).not.toContain(bad);
    expect(STATE_EXAMPLES.find((x) => x.id === "accepted")!.text).toContain("does not mean anyone saw, read or acted");
    expect(STATE_EXAMPLES.find((x) => x.id === "unknown")!.text).toContain("could duplicate");
    expect(STATE_EXAMPLES.map((x) => x.id)).toEqual(["waiting", "accepted", "rejected", "unknown"]);
    expect(BEFORE_DELIVERY.filter((x) => x.proposed).every((x) => x.proposed!.startsWith("Proposed"))).toBe(true);
  });
});
