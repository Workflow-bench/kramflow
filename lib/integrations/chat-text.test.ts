import { describe, expect, it } from "vitest";
import { boundText, cleanText, eventPath, maskContacts, safeEventLink, slackText, teamsText } from "./chat-text";

describe("chat text rules (Settings 09 / U03)", () => {
  it("masks the recognised contact shapes and states no more than that", () => {
    const t = maskContacts("Mail a.b+c@x-y.example.org, call (602) 555-0100, see https://x.example/p?q=1 and www.y.example, @channel and @here");
    for (const bad of ["a.b+c@", "555-0100", "x.example/p", "www.y.example", "@channel", "@here"]) expect(t).not.toContain(bad);
    // A name or an unusual shape is NOT recognised: the policy is a limited pattern list, not a privacy guarantee.
    expect(maskContacts("Ask Jordan Smith at 12 Main Street")).toBe("Ask Jordan Smith at 12 Main Street");
  });
  it("removes control, bidi and zero-width characters, collapses breaks, and keeps safe punctuation", () => {
    expect(cleanText("Q&A ‮evil​\n\nline\t(2) \"quoted\" - 50%", 100)).toBe("Q&A evil line (2) \"quoted\" - 50%");
  });
  it("bounds by characters with a visible ellipsis and leaves a normal title unchanged", () => {
    expect(cleanText("Spring Gala: plan issued", 120)).toBe("Spring Gala: plan issued");
    expect(boundText("é".repeat(10), 5)).toBe("éééé…");
    expect(cleanText("a@b.example ".repeat(100), 40).length).toBeLessThanOrEqual(40);
    expect([...boundText("😀".repeat(8), 4)]).toHaveLength(4);
  });
  it("encodes for each channel without deleting characters", () => {
    expect(slackText("a & b <c> *d*")).toBe("a &amp; b &lt;c&gt; *d*");
    expect(teamsText("a & b <c> *d* [e](f)")).toBe("a & b <c\\> \\*d\\* \\[e\\](f)");
  });
  it("builds paths only for a plain event id and a registered destination", () => {
    expect(eventPath("e1", "/operator/cue-sheet")).toBe("/e/e1/operator/cue-sheet");
    expect(eventPath("e1", "/readiness")).toBe("/e/e1/readiness");
    expect(eventPath("e1", "/plan")).toBeNull();
    expect(eventPath("e1", "/remote")).toBeNull(); // opens in a new tab: not a chat destination
    expect(eventPath("e/../x", "/readiness")).toBeNull();
    expect(eventPath("", "/readiness")).toBeNull();
  });
  it("accepts a link only when it is this event's supported destination on the app's own origin", () => {
    const app = "https://app.example.com";
    expect(safeEventLink("/e/e1/operator/cue-sheet", "e1", app)).toBe("https://app.example.com/e/e1/operator/cue-sheet");
    expect(safeEventLink("https://app.example.com/e/e1/readiness", "e1", `${app}/ignored/path`)).toBe("https://app.example.com/e/e1/readiness");
    const bad = ["https://outside.invalid/e/e1/readiness", "http://app.example.com/e/e1/readiness", "//outside.invalid/e/e1/readiness", "javascript:alert(1)", "data:text/html,x", "/e/e2/readiness", "/e/e1/plan", "/e/e1/readiness?x=1", "/e/e1/readiness#x", "/e/e1/../e2/readiness",
      "/e/e1/readiness/../settings", "/e/e1/%2e%2e/readiness", "/e/e1%2freadiness", "https://u:p@app.example.com/e/e1/readiness", "/e/e1/readiness\\x", " /e/e1/readiness", "/e/e1/readiness ", "readiness", "", "/e/e1/settings/extra"];
    for (const b of bad) expect(safeEventLink(b, "e1", app), b).toBeNull();
    expect(safeEventLink("/e/e1/readiness", "e1", "javascript:alert(1)")).toBeNull();
    expect(safeEventLink("/e/e1/readiness", "e1", "https://u:p@app.example.com")).toBeNull();
  });
});
