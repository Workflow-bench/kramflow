import { describe, expect, it } from "vitest";
import { classifyDelivery, dedupeKey, scrub, slackPayload, STATUS_TEXT, teamsPayload, validateWebhookTarget, type UpdateMessage } from "./notifier";

const m: UpdateMessage = { kind: "plan-issued", eventId: "e1", subject: "Version 3 issued", summary: "Opening moved 15 min. Call Ana on +1 555 010 0100 or ana@example.com", recordPath: "/e/e1/operator/cue-sheet/issues", version: 3, audience: "team" };
describe("notifier (KF-308)", () => {
  it("the same message about the same record version has one key; another version, destination or channel has another", () => {
    const k = dedupeKey("slack", "d1", m);
    expect(dedupeKey("slack", "d1", { ...m })).toBe(k);
    expect(dedupeKey("slack", "d1", { ...m, version: 4 })).not.toBe(k);
    expect(dedupeKey("slack", "d2", m)).not.toBe(k);
    expect(dedupeKey("teams", "d1", m)).not.toBe(k);
  });
  it("emails and phone numbers never reach a chat message; the text is bounded", () => {
    const s = scrub(m.summary);
    expect(s).not.toContain("ana@example.com");
    expect(s).not.toContain("555");
    expect(scrub("x".repeat(1000)).length).toBe(400);
    expect(JSON.stringify(slackPayload(m, "https://app.example.com"))).not.toContain("ana@example.com");
    expect(JSON.stringify(teamsPayload(m, "https://app.example.com"))).not.toContain("555 010");
  });
  it("both payloads link back to the authoritative record in KramFlow", () => {
    expect(JSON.stringify(slackPayload(m, "https://app.example.com"))).toContain("https://app.example.com/e/e1/operator/cue-sheet/issues");
    expect(JSON.stringify(teamsPayload(m, "https://app.example.com"))).toContain("https://app.example.com/e/e1/operator/cue-sheet/issues");
  });
  it("markup characters in the subject cannot break out of the message formatting", () => {
    const p = JSON.stringify(slackPayload({ ...m, subject: "*bold* <!channel> `x`" }, "https://a.example"));
    expect(p).not.toContain("<!channel>");
  });
  it("webhook targets must be https on an approved host, without credentials", () => {
    expect(validateWebhookTarget("https://hooks.slack.com/services/T/B/x", ["hooks.slack.com"])).toEqual({ ok: true });
    for (const u of ["http://hooks.slack.com/x", "https://u:p@hooks.slack.com/x", "https://evil.example/x", "nope"]) expect(validateWebhookTarget(u, ["hooks.slack.com"]).ok, u).toBe(false);
  });
  it("provider answers are classified honestly: 2xx is accepted not read; 429/5xx retry; other 4xx is dead", () => {
    expect(classifyDelivery(200)).toEqual({ status: "sent", retry: false });
    expect(classifyDelivery(429)).toEqual({ status: "failed", retry: true });
    expect(classifyDelivery(503).retry).toBe(true);
    expect(classifyDelivery(404)).toEqual({ status: "dead", retry: false });
    expect(STATUS_TEXT.sent).toContain("does not mean anyone read it");
  });

  // Settings 09 (U03): the whole message is sanitized, punctuation is encoded for the channel, and the record link is constrained.
  describe("whole-message sanitizing and links (Settings 09)", () => {
    const app = "https://app.example.com";
    const subj: UpdateMessage = { ...m, subject: "Call lead@example.com or +1 555 010 0199 about Q&A", summary: "Plain." };
    it("masks contact values in the SUBJECT of both channels and in every text field", () => {
      for (const p of [JSON.stringify(slackPayload(subj, app)), JSON.stringify(teamsPayload(subj, app))]) { expect(p).not.toContain("lead@example.com"); expect(p).not.toContain("555 010"); expect(p).toContain("[email hidden]"); }
    });
    it("keeps & in a legitimate title, encoded for Slack and unchanged for the card", () => {
      const sp = slackPayload({ ...m, subject: "Q&A <Main> *Hall*" }, app);
      expect(sp.text).toContain("Q&amp;A &lt;Main&gt; *Hall*");
      expect(sp.mrkdwn).toBe(false);
      const card = (teamsPayload({ ...m, subject: "Q&A <Main> *Hall*" }, app).attachments as { content: { body: { text: string }[]; fallbackText: string } }[])[0].content;
      expect(card.body[0].text).toBe("Q&A <Main\\> \\*Hall\\*"); // markdown-starting characters are backslash-escaped; & is untouched
      expect(card.fallbackText).toContain("Q&A <Main> *Hall*"); // fallback text is plain, not markdown
    });
    it("cannot form a Slack mention, link or channel reference, or a channel-wide mention word", () => {
      const sp = JSON.stringify(slackPayload({ ...m, subject: "<!channel> <https://evil.example|click> @here", summary: "<@U123> @channel www.evil.example" }, app));
      for (const bad of ["<!channel>", "<https://evil", "<@U123>", "@here", "@channel", "www.evil.example"]) expect(sp).not.toContain(bad);
    });
    it("accepts only this event's supported destinations as the record link; anything else gets no action", () => {
      const ok = JSON.stringify(slackPayload(m, app));
      expect(ok).toContain("https://app.example.com/e/e1/operator/cue-sheet/issues");
      for (const p of ["https://outside.invalid/record", "//outside.invalid/x", "javascript:alert(1)", "data:text/html,x", "/e/other/operator/cue-sheet", "/e/e1/plan", "/e/e1/operator/cue-sheet?x=1", "/e/e1/operator/cue-sheet#a", "/e/e1/../e2/operator", "/e/e1/operator/cue-sheet/%2e%2e/x", "https://user:pw@app.example.com/e/e1/operator/cue-sheet", "\\\\evil\\x"]) {
        const sp = JSON.stringify(slackPayload({ ...m, recordPath: p }, app)), tp = JSON.stringify(teamsPayload({ ...m, recordPath: p }, app));
        for (const out of [sp, tp]) { expect(out, p).not.toContain("outside.invalid"); expect(out, p).not.toContain("Open in KramFlow"); }
      }
    });
    it("bounds long text visibly without cutting normal titles", () => {
      expect(slackPayload({ ...m, subject: "x".repeat(300) }, app).blocks[0]).toMatchObject({ text: { text: `${"x".repeat(119)}…` } });
      expect(slackPayload({ ...m, subject: "Spring Gala: plan issued" }, app).blocks[0]).toMatchObject({ text: { text: "Spring Gala: plan issued" } });
    });
  });
});
