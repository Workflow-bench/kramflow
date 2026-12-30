import { describe, expect, it } from "vitest";
import { beginSignOutDiscard, signOutDiscardPending } from "@/lib/auth/sign-out-pending";
import { forgetIncompleteDiscard, incompleteDiscardRemembered, rememberIncompleteDiscard } from "@/lib/auth/discard-notice";

describe("the discarding sign-out holds the page that started it, and only until the answer is in (KF-17)", () => {
  it("is pending from dispatch until lifted; lifting twice is harmless", () => {
    expect(signOutDiscardPending()).toBe(false);
    const lift = beginSignOutDiscard();
    expect(signOutDiscardPending()).toBe(true);
    lift(); lift();
    expect(signOutDiscardPending()).toBe(false);
  });
});

describe("the incomplete-discard warning survives the navigation, and says whether it could be kept", () => {
  it("is remembered, read back and forgotten; storage that refuses says so", () => {
    const g = globalThis as unknown as { window?: unknown };
    const real = g.window;
    const mem: Record<string, string> = {};
    g.window = { sessionStorage: { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; }, removeItem: (k: string) => { delete mem[k]; } } };
    try {
      expect(incompleteDiscardRemembered()).toBe(false);
      expect(rememberIncompleteDiscard()).toBe(true);
      expect(incompleteDiscardRemembered()).toBe(true);
      expect(Object.values(mem)).toEqual(["1"]); // a flag only: no account id, text or count
      forgetIncompleteDiscard();
      expect(incompleteDiscardRemembered()).toBe(false);
      g.window = { get sessionStorage(): never { throw new DOMException("denied", "SecurityError"); } };
      expect(rememberIncompleteDiscard()).toBe(false);
      expect(incompleteDiscardRemembered()).toBe(false);
    } finally { g.window = real; }
  });
});
