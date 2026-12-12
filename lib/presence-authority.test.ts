import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Inventory KF-119: who is looking is not who may act. SOURCE-LEVEL: it shows presence is a display-only signal in this
// code base - nothing on the server reads it, nothing it produces feeds a permission check - and that the words shown
// to people do not claim control. It cannot prove behaviour of the realtime service itself.
const root = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (n === "node_modules" || n === ".next" || n.startsWith(".")) return [];
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}
const rel = (p: string) => path.relative(root, p).replace(/\\/g, "/");

describe("presence is not authority", () => {
  it("no server code (routes, lib/server) reads presence", () => {
    const hits = ["app/api", "lib/server"].flatMap((d) => walk(path.join(root, d))).filter((p) => /presenceState|\.track\(|presence: *\{|config: *\{[^}]*presence/.test(readFileSync(p, "utf8"))).map(rel); // the realtime presence API specifically
    expect(hits).toEqual([]);
  });
  it("the presence hooks import no permission, role or capability module", () => {
    for (const f of ["lib/use-operator-presence.ts", "lib/use-item-editing-presence.ts"]) {
      const src = read(f);
      expect(src, f).not.toMatch(/capabilit|useIsOwner|useCanEdit|requireEventAccess|authority|can\(/);
    }
  });
  it("only two modules consume presence, and neither decides access from it", () => {
    const users = walk(path.join(root, "components")).concat(walk(path.join(root, "app")), walk(path.join(root, "lib")))
      .filter((p) => /usei?\w*Presence\(|useOperatorPresence\(|useItemEditingPresence\(/.test(readFileSync(p, "utf8")))
      .map(rel)
      .filter((f) => !f.startsWith("lib/use-"))
      .sort();
    expect(users).toEqual(["app/e/[eventId]/operator/page.tsx", "components/forms/program-form.tsx"]);
    // program-form: the presence flag shows a notice; it must not disable saving or alter the submit gate.
    const form = read("components/forms/program-form.tsx");
    expect(form.split("\n").filter((l) => /othersEditing/.test(l) && /disabled|canSave|readOnly/.test(l))).toEqual([]);
  });
  it("what people read says 'has this open', never 'has control' or 'is in charge'", () => {
    const form = read("components/forms/program-form.tsx");
    expect(form).toContain("Another operator has this item open right now");
    const shown = (form + read("app/e/[eventId]/operator/page.tsx")).split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    expect(shown).not.toMatch(/has control|in control|is in charge|controlling/i);
  });
});
