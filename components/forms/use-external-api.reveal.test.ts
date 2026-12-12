import { describe, expect, it } from "vitest";
import { addReveal, lostFor, type Reveal } from "./use-external-api";
import type { CredView } from "@/lib/external-api/contract";

// Settings 07 R2 (pure): the held one-time results. Synthetic tokens only.
const mk = (credentialId: string, label: string): Omit<Reveal, "id"> => ({ kind: "create", credentialId, label, token: `kf_live_${"S".repeat(40)}${credentialId}`, masked: true, copy: "none", closing: false, expiresAt: null });
const cred = (id: string) => ({ id } as CredView);

describe("addReveal never replaces or drops a held secret", () => {
  it("appends behind the visible result; the first stays first", () => {
    let l: Reveal[] = [];
    l = addReveal(l, mk("a", "First")); const firstId = l[0].id;
    l = addReveal(l, mk("b", "Second"));
    expect(l.map((r) => r.label)).toEqual(["First", "Second"]);
    expect(l[0].id).toBe(firstId);
    expect(new Set(l.map((r) => r.id)).size).toBe(2);
  });
  it("the same credential delivered again (a repeat) cannot overwrite the held original", () => {
    let l = addReveal([], mk("a", "First")); const tok = l[0].token;
    l = addReveal(l, { ...mk("a", "First"), token: "kf_live_" + "X".repeat(43) });
    expect(l).toHaveLength(1); expect(l[0].token).toBe(tok);
  });
});
describe("lostFor: a result without a secret never mislabels a held one", () => {
  const held = addReveal([], mk("a", "First"));
  const lost = (id: string) => ({ kind: "create" as const, credential: cred(id), message: "m" });
  it("is null for a credential whose secret is held, and applies to any other", () => {
    expect(lostFor(held, lost("a"))).toBeNull();
    expect(lostFor(held, lost("b"))).toMatchObject({ credential: { id: "b" } });
    expect(lostFor([], lost("a"))).toMatchObject({ credential: { id: "a" } });
  });
});
