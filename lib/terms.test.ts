import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BANNED_TERMS, TERMS } from "./terms";

// Inventory KF-019. SOURCE-LEVEL: checks the string literals that are shown to people (JSX text, labels, toasts, API
// error messages), not identifiers or database names.
const root = path.resolve(__dirname, "..");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (n === "node_modules" || n === ".next" || n.startsWith(".")) return [];
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}
const files = ["app", "components"].flatMap((d) => walk(path.join(root, d))).filter((p) => !p.includes("(catalog)/dev") && !p.includes("/dev/"));

describe("vocabulary", () => {
  it("defines one label per concept and no label is reused", () => {
    const labels = Object.values(TERMS).map((t) => t.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
  it("no user-facing string says 'partition'", () => {
    const hits: string[] = [];
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        // string literals and JSX text only
        const shown = [...line.matchAll(/"([^"\n]*)"|`([^`\n]*)`|>([^<>{}\n]+)</g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
        for (const s of shown) {
          if (/^[\w.$@/-]+$/.test(s)) continue; // identifiers, table names, import paths, rpc names
          if (/insert_program_into_partition|bulk_move_programs_to_partition|\/api\//.test(s)) continue;
          if (BANNED_TERMS[0].word.test(s)) hits.push(`${path.relative(root, f)}:${i + 1}: ${s.trim().slice(0, 80)}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });
});
