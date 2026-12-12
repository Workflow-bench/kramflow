import { describe, expect, it } from "vitest";
import { orderBlocks, readEstimate, visibleBlocks, wordCount } from "./script-blocks";

const b = (id: string, blockKind: "spoken" | "technical" | "operator_private", text: string, position = 0) => ({ id, cueId: "c", blockKind, text, position });
describe("script blocks (KF-402, 403)", () => {
  it("fixed reading order: position, then spoken before technical before private, then id", () => {
    expect(orderBlocks([b("c", "operator_private", "x"), b("b", "technical", "x"), b("a", "spoken", "x"), b("z", "spoken", "x", -1)]).map((x) => x.id)).toEqual(["z", "a", "b", "c"]);
  });
  it("operator-only blocks are for managers", () => {
    expect(visibleBlocks([b("a", "spoken", "x"), b("p", "operator_private", "x")], false).map((x) => x.id)).toEqual(["a"]);
    expect(visibleBlocks([b("a", "spoken", "x"), b("p", "operator_private", "x")], true)).toHaveLength(2);
  });
});
describe("readEstimate (KF-404)", () => {
  const spoken = (n: number) => b("s", "spoken", Array.from({ length: n }, () => "word").join(" "));
  it("counts spoken words only, states the assumption and calls itself an estimate", () => {
    const e = readEstimate([spoken(300), b("t", "technical", "lots of technical words here"), b("p", "operator_private", "secret words")]);
    expect(e).toMatchObject({ words: 300, minutes: 2, wpm: 150 });
    expect(e.text).toContain("estimate, not a measurement");
    expect(e.text).toContain("300 spoken words at 150 words a minute");
  });
  it("never replaces the typed duration: it compares and says the planned length stays", () => {
    expect(readEstimate([spoken(450)], 150, 2).text).toContain("stays as typed");
    expect(readEstimate([spoken(450)], 150, 2).text).toContain("about 1 min over");
    expect(readEstimate([spoken(150)], 150, 5).text).toContain("fits inside it");
  });
  it("a manual rate is clamped to a sane range; no spoken words says so", () => {
    expect(readEstimate([spoken(100)], 5).wpm).toBe(60);
    expect(readEstimate([spoken(100)], 999).wpm).toBe(260);
    expect(readEstimate([b("t", "technical", "x")]).minutes).toBeNull();
  });
  it("formatting marks do not count as words", () => {
    expect(wordCount("**bold** and [a link](https://x.co)")).toBe(5);
  });
});
