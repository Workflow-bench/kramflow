import { describe, expect, it } from "vitest";
import { isSafeUrl, parseRich, plainOf } from "./rich-text";

describe("isSafeUrl", () => {
  it("allows web, mail and phone links", () => {
    for (const u of ["https://example.com/a?b=1", "http://example.com", "mailto:a@b.co", "tel:+15551234"]) expect(isSafeUrl(u)).toBe(true);
  });
  it("rejects script, data, file, credentials, whitespace and control characters", () => {
    for (const u of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,<script>", "file:///etc/passwd", "vbscript:x", "https://user:pw@example.com", "https://exa mple.com", "https://x.com/\u0000", "", "/relative"]) expect(isSafeUrl(u)).toBe(false);
  });
});

describe("parseRich", () => {
  it("parses bold, italic and links", () => {
    const t = parseRich("a **b** *c* [d](https://e.co)");
    expect(t.map((x) => x.t)).toEqual(["text", "bold", "text", "italic", "text", "link"]);
  });
  it("never produces a link for an unsafe target; the text stays visible", () => {
    const t = parseRich("[click](javascript:alert(1))");
    expect(t.every((x) => x.t !== "link")).toBe(true);
    expect(plainOf("[click](javascript:alert(1))")).toBe("[click](javascript:alert(1))");
  });
  it("keeps raw HTML as inert text", () => {
    const t = parseRich("<img src=x onerror=alert(1)> <script>x</script>");
    expect(t).toEqual([{ t: "text", v: "<img src=x onerror=alert(1)> <script>x</script>" }]);
  });
  it("links bare URLs without swallowing trailing punctuation", () => {
    const t = parseRich("see https://example.com/page.");
    expect(t[1]).toMatchObject({ t: "link", href: "https://example.com/page" });
    expect(t[2]).toEqual({ t: "text", v: "." });
  });
  it("leaves unbalanced markers alone", () => {
    expect(plainOf("**open and *half")).toBe("**open and *half");
  });
  it("flattens to plain text for outputs, keeping link targets", () => {
    expect(plainOf("Call **Ana** at [desk](https://x.co/d)")).toBe("Call Ana at desk (https://x.co/d)");
  });
  it("bounds length and nesting", () => {
    expect(plainOf("x".repeat(30_000)).length).toBe(20_000);
    expect(() => parseRich("**" .repeat(5000) + "a")).not.toThrow();
  });
});
