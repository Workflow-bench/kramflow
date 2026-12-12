import { describe, expect, it } from "vitest";
import { ackCreate, ackRename, ackRevoke, ackRotate, lifetimeIs } from "./contract";
import { refusalText } from "@/components/forms/use-external-api";

// Settings 07 R1 F1/F3 (pure). Independent of Codex's residual-contract.test.ts, which is preserved unchanged. A lifetime is exactly N days between the two database-written timestamps; no tolerance, no browser clock.
const EV = "e1", A = "22222222-2222-4222-8222-222222222222", B = "33333333-3333-4333-8333-333333333333", ATT = "11111111-1111-4111-8111-111111111111";
const TOKEN = "kf_live_" + "a".repeat(43);
const day = (n: number) => new Date(Date.parse("2026-11-18T00:00:00Z") + n * 86_400_000).toISOString();
const cred = (o: Record<string, unknown> = {}) => ({ id: A, event_id: EV, label: "FOH", scopes: ["state:read"], created_at: day(0), last_used_at: null, expires_at: day(90), revoked_at: null, version: 1, rotated_from: null, replaced_by: null, attempt_id: ATT, intent: { kind: "create", label: "FOH", expiresInDays: 90 }, ...o });
const sent = (o: Record<string, unknown> = {}) => ({ label: "FOH", days: 90 as number | null, eventId: EV, attemptId: ATT, ...o });

describe("lifetimeIs: the five options stay distinct", () => {
  it.each([[30], [90], [180], [365]])("%i days accepts exactly %i and nothing else", (n) => {
    for (const m of [30, 90, 180, 365, 31, 89, 91, 366]) expect(lifetimeIs({ createdAt: day(0), expiresAt: day(m) }, n)).toBe(m === n);
    expect(lifetimeIs({ createdAt: day(0), expiresAt: null }, n)).toBe(false);
  });
  it("explicit no-expiry is null only; one second off a day count is not accepted", () => {
    expect(lifetimeIs({ createdAt: day(0), expiresAt: null }, null)).toBe(true);
    expect(lifetimeIs({ createdAt: day(0), expiresAt: day(30) }, null)).toBe(false);
    expect(lifetimeIs({ createdAt: day(0), expiresAt: new Date(Date.parse(day(30)) + 1000).toISOString() }, 30)).toBe(false);
  });
});

describe("ackCreate bound to event, request and frozen intent", () => {
  it("accepts the exact request; refuses another lifetime in every direction", () => {
    expect(ackCreate({ ok: true, credential: cred(), token: TOKEN }, sent()).ok).toBe(true);
    for (const d of [30, 180, 365, null]) expect(ackCreate({ ok: true, credential: cred(), token: TOKEN }, sent({ days: d })).ok, String(d)).toBe(false);
    expect(ackCreate({ ok: true, credential: cred({ expires_at: null, intent: { kind: "create", label: "FOH", expiresInDays: null } }), token: TOKEN }, sent({ days: 90 })).ok).toBe(false);
  });
  it("refuses a credential for another event, another attempt, or with a different stored intent, even if the lifetime fits", () => {
    for (const bad of [cred({ event_id: "e2" }), cred({ attempt_id: B }), cred({ intent: { kind: "create", label: "FOH", expiresInDays: 30 } }), cred({ intent: { kind: "create", label: "Other", expiresInDays: 90 } }), cred({ intent: null }), cred({ intent: { kind: "rotate", from: A, version: 1 } })]) expect(ackCreate({ ok: true, credential: bad, token: TOKEN }, sent()).ok).toBe(false);
  });
  it("a replay is bound by intent (a later rename may change the label) and never carries a token", () => {
    const renamed = cred({ label: "Renamed", version: 2 });
    expect(ackCreate({ ok: true, replay: true, credential: renamed }, sent())).toMatchObject({ ok: true, token: null });
    expect(ackCreate({ ok: true, replay: true, credential: cred({ intent: { kind: "create", label: "FOH", expiresInDays: 30 } }) }, sent()).ok).toBe(false);
    expect(ackCreate({ ok: true, replay: true, credential: cred({ expires_at: day(30) }) }, sent()).ok).toBe(false);
  });
  it("a fresh answer still needs its one-time token, label and version 1", () => {
    expect(ackCreate({ ok: true, credential: cred() }, sent()).ok).toBe(false);
    expect(ackCreate({ ok: true, credential: cred({ label: "Other", intent: { kind: "create", label: "Other", expiresInDays: 90 } }), token: TOKEN }, sent()).ok).toBe(false);
    expect(ackCreate({ ok: true, credential: cred({ version: 2 }), token: TOKEN }, sent()).ok).toBe(false);
  });
});

describe("ackRotate preserves expiry and binds to the request", () => {
  const prev = (o: Record<string, unknown> = {}) => cred({ id: A, revoked_at: day(1), replaced_by: B, version: 2, attempt_id: null, intent: null, expires_at: day(30), ...o });
  const next = (o: Record<string, unknown> = {}) => cred({ id: B, rotated_from: A, expires_at: day(30), intent: { kind: "rotate", from: A, version: 1 }, ...o });
  const s = { id: A, version: 1, label: "FOH", eventId: EV, attemptId: ATT };
  it("accepts equal expiry, including explicit null on both", () => {
    expect(ackRotate({ ok: true, previous: prev(), credential: next(), token: TOKEN }, s)).toMatchObject({ ok: true });
    expect(ackRotate({ ok: true, previous: prev({ expires_at: null }), credential: next({ expires_at: null }), token: TOKEN }, s).ok).toBe(true);
  });
  it("refuses any expiry difference (later, earlier, null vs dated, dated vs null)", () => {
    for (const [p, n] of [[day(30), day(31)], [day(30), day(29)], [day(30), null], [null, day(30)]] as const) expect(ackRotate({ ok: true, previous: prev({ expires_at: p }), credential: next({ expires_at: n }), token: TOKEN }, s).ok).toBe(false);
  });
  it("refuses another event, attempt, version in the intent, or a replay with inconsistent rows", () => {
    for (const bad of [next({ event_id: "e2" }), next({ attempt_id: B }), next({ intent: { kind: "rotate", from: A, version: 2 } }), next({ intent: null })]) expect(ackRotate({ ok: true, previous: prev(), credential: bad, token: TOKEN }, s).ok).toBe(false);
    expect(ackRotate({ ok: true, replay: true, previous: prev({ expires_at: day(60) }), credential: next() }, s).ok).toBe(false);
    expect(ackRotate({ ok: true, replay: true, previous: prev(), credential: next() }, s)).toMatchObject({ ok: true, token: null });
  });
});

describe("intent equality ignores key order (Postgres jsonb reorders keys)", () => {
  it("accepts the same intent in the order the database returns it", () => {
    const p = cred({ id: A, revoked_at: day(1), replaced_by: B, version: 2, attempt_id: null, intent: null, expires_at: day(30) });
    const n = cred({ id: B, rotated_from: A, expires_at: day(30), intent: { version: 1, kind: "rotate", from: A } });
    expect(ackRotate({ ok: true, previous: p, credential: n, token: TOKEN }, { id: A, version: 1, label: "FOH", eventId: EV, attemptId: ATT }).ok).toBe(true);
    expect(ackCreate({ ok: true, credential: cred({ intent: { expiresInDays: 90, label: "FOH", kind: "create" } }), token: TOKEN }, sent()).ok).toBe(true);
    expect(ackCreate({ ok: true, credential: cred({ intent: { expiresInDays: 30, label: "FOH", kind: "create" } }), token: TOKEN }, sent()).ok).toBe(false);
  });
});

describe("revoke and rename are bound to the event", () => {
  it("another event's row is not success", () => {
    expect(ackRevoke({ ok: true, credential: cred({ revoked_at: day(1), version: 2 }) }, { id: A, version: 1, eventId: EV }).ok).toBe(true);
    expect(ackRevoke({ ok: true, credential: cred({ revoked_at: day(1), version: 2, event_id: "e2" }) }, { id: A, version: 1, eventId: EV }).ok).toBe(false);
    expect(ackRename({ ok: true, credential: cred({ label: "N", version: 2, event_id: "e2" }) }, { id: A, version: 1, label: "N", eventId: EV }).ok).toBe(false);
  });
});

describe("refusalText: what a refused request proves", () => {
  it("never says a refused key works", () => {
    for (const op of ["rotate", "revoke"] as const) for (const code of ["revoked", "expired", "credential_stale", "credential_not_found", "not_rotatable", "attempt_conflict", undefined]) expect(refusalText(op, { message: "Server says no.", code }), `${op} ${code}`).not.toMatch(/still works|old key still|remains? (active|usable)/i);
  });
  it("states the server's own reason for revoked/expired and keeps stale and missing unknown", () => {
    expect(refusalText("rotate", { message: "x", code: "revoked" })).toMatch(/no longer works/);
    expect(refusalText("rotate", { message: "x", code: "expired" })).toMatch(/no longer works/);
    expect(refusalText("rotate", { message: "x", code: "credential_stale" })).toMatch(/not known until the list is read again/);
    expect(refusalText("rotate", { message: "x", code: "credential_not_found" })).toMatch(/not known/);
    expect(refusalText("revoke", { message: "x", code: "credential_stale" })).toMatch(/revoked nothing/);
    expect(refusalText("rotate", { message: "Nope.", code: "limit" })).toMatch(/created no replacement/);
  });
});
