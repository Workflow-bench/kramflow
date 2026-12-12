import { describe, expect, it } from "vitest";
import { blockedBy, DEFAULT_LOCK_MINUTES, isActive, lockSentence, lockView, MAX_LOCK_MINUTES, validateLockInput, type RowLock } from "./row-locks";

const NOW = Date.parse("2026-11-02T10:00:00Z");
const lock = (o: Partial<RowLock> = {}): RowLock => ({ programId: "c1", eventId: "e", ownerUserId: "u1", ownerName: "Ana", reason: "rewriting the opening", createdAt: "2026-11-02T09:55:00Z", expiresAt: "2026-11-02T10:05:00Z", ...o });

describe("row locks (KF-066)", () => {
  it("a lock needs a reason and is bounded: default 10 minutes, at most 30", () => {
    expect(validateLockInput("ab", 5)).toMatchObject({ ok: false });
    expect(validateLockInput("x".repeat(161), 5)).toMatchObject({ ok: false });
    expect(validateLockInput("rewriting", undefined)).toEqual({ ok: true, reason: "rewriting", minutes: DEFAULT_LOCK_MINUTES });
    expect(validateLockInput("rewriting", MAX_LOCK_MINUTES + 1)).toMatchObject({ ok: false });
    expect(validateLockInput("rewriting", 0)).toMatchObject({ ok: false });
    expect(validateLockInput("  rewriting  ", "15")).toEqual({ ok: true, reason: "rewriting", minutes: 15 });
  });
  it("expired locks do not block; others' active locks do; your own never block you", () => {
    const expired = lock({ programId: "c2", expiresAt: "2026-11-02T09:59:59Z" });
    const mine = lock({ programId: "c3", ownerUserId: "me" });
    expect(isActive(expired, NOW)).toBe(false);
    expect(blockedBy([lock(), expired, mine], ["c1", "c2", "c3", "c4"], "me", NOW).map((l) => l.programId)).toEqual(["c1"]);
  });
  it("only cues in the request are checked: a lock on one cue does not touch another", () => {
    expect(blockedBy([lock()], ["c9"], "me", NOW)).toEqual([]);
  });
  it("the view says whose lock, why, and how long is left", () => {
    const v = lockView(lock(), "me", NOW);
    expect(v).toMatchObject({ ownerName: "Ana", mine: false, minutesLeft: 5 });
    expect(lockSentence(v)).toBe("Ana is editing this cue (rewriting the opening). The lock ends in 5 minutes.");
    expect(lockSentence({ ...v, mine: true, minutesLeft: 1 })).toBe("You are editing this cue (rewriting the opening). The lock ends within a minute.");
  });
});
