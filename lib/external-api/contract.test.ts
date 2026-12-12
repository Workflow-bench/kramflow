import { describe, expect, it } from "vitest";
import { ackCreate, ackRename, ackRevoke, ackRotate, parseCredentialsRead, parseStateObservation, statusOf, validateLabel, abilityText } from "./contract";

// Settings 07: strict parsing and acknowledgements. A bare ok:true, a different credential, a contradictory row or a missing key is NEVER success.
const A = "22222222-2222-4222-8222-222222222222", B = "33333333-3333-4333-8333-333333333333";
const TOKEN = "kf_live_" + "a".repeat(43);
const row = (o: Record<string, unknown> = {}) => ({ id: A, event_id: "e1", label: "FOH", scopes: ["state:read"], created_at: "2026-11-18T00:00:00Z", last_used_at: null, expires_at: null, revoked_at: null, version: 1, rotated_from: null, replaced_by: null, attempt_id: null, ...o });
const list = (credentials: unknown, serverNow: unknown = "2026-11-18T12:00:00Z") => ({ ok: true, credentials, serverNow });

describe("parseCredentialsRead", () => {
  it("accepts a valid list and a confirmed empty list", () => {
    expect(parseCredentialsRead(list([row()]), "e1")).toMatchObject({ kind: "ready", credentials: [{ id: A, label: "FOH" }] });
    expect(parseCredentialsRead(list([]), "e1")).toMatchObject({ kind: "ready", credentials: [] });
  });
  it("recognises the not-enabled answer as its own state", () => { expect(parseCredentialsRead({ ok: false, code: "storage_missing" }, "e1")).toEqual({ kind: "storage_missing" }); });
  it.each([
    ["a map instead of a list", list({ bad: true })], ["no server time", { ok: true, credentials: [] }], ["ok:false", { ok: false }], ["null", null], ["a string", "x"],
    ["a record for another event", list([row({ event_id: "e2" })])], ["no event identity", list([(({ event_id: _e, ...r }) => (void _e, r))(row())])], ["a non-uuid id", list([row({ id: "cred-a" })])], ["a duplicate id", list([row(), row()])],
    ["an empty label", list([row({ label: " " })])], ["an unknown scope", list([row({ scopes: ["admin"] })])], ["empty scopes", list([row({ scopes: [] })])], ["a bad date", list([row({ created_at: "soon" })])],
    ["a bad last use", list([row({ last_used_at: 5 })])], ["a bad expiry", list([row({ expires_at: "x" })])], ["version 0", list([row({ version: 0 })])], ["a fractional version", list([row({ version: 1.5 })])], ["a bad replaced_by", list([row({ replaced_by: "x" })])],
  ])("refuses %s (never 'no credentials')", (_n, body) => { expect(parseCredentialsRead(body, "e1")).toBeNull(); });
});

describe("statusOf is judged on the server time that came with the list", () => {
  const c = (o: Record<string, unknown>) => parseCredentialsRead(list([row(o)]), "e1") as { credentials: Parameters<typeof statusOf>[0][] };
  const now = Date.parse("2026-11-18T12:00:00Z");
  it("active, expired, revoked and legacy control", () => {
    expect(statusOf(c({}).credentials[0], now)).toBe("active");
    expect(statusOf(c({ expires_at: "2026-11-18T11:59:59Z" }).credentials[0], now)).toBe("expired");
    expect(statusOf(c({ expires_at: "2026-11-18T12:00:01Z" }).credentials[0], now)).toBe("active");
    expect(statusOf(c({ revoked_at: "2026-11-18T10:00:00Z", expires_at: "2020-01-01T00:00:00Z" }).credentials[0], now)).toBe("revoked");
    expect(statusOf(c({ scopes: ["state:read", "live:control"] }).credentials[0], now)).toBe("legacy_control");
  });
  it("describes abilities without implying control works", () => { expect(abilityText(["state:read", "live:control"]).join(" ")).toMatch(/not available/); });
});

describe("acknowledgements", () => {
  it("create: needs the stored read-only credential at version 1 with the label and expiry asked for, and a key unless it is a replay", () => {
    const sent = { label: "FOH", days: null as number | null };
    expect(ackCreate({ ok: true, credential: row(), token: TOKEN }, sent)).toMatchObject({ ok: true, token: TOKEN });
    expect(ackCreate({ ok: true, replay: true, credential: row() }, sent)).toMatchObject({ ok: true, token: null });
    for (const bad of [{ ok: true }, { ok: true, credential: row() }, { ok: true, credential: row(), token: "short" }, { ok: true, credential: row({ label: "Other" }), token: TOKEN }, { ok: true, credential: row({ version: 2 }), token: TOKEN },
      { ok: true, credential: row({ scopes: ["state:read", "live:control"] }), token: TOKEN }, { ok: true, credential: row({ revoked_at: "2026-11-18T00:00:00Z" }), token: TOKEN }, { ok: true, credential: row({ expires_at: "2027-01-01T00:00:00Z" }), token: TOKEN }, { ok: false }, null]) expect(ackCreate(bad, sent).ok).toBe(false);
    expect(ackCreate({ ok: true, credential: row(), token: TOKEN }, { label: "FOH", days: 30 }).ok).toBe(false);
  });
  it("rotate: the original is revoked at version+1 and replaced by a different read-only credential that names it", () => {
    const sent = { id: A, version: 1, label: "FOH" };
    const good = { ok: true, credential: row({ id: B, rotated_from: A }), previous: row({ revoked_at: "2026-11-18T01:00:00Z", replaced_by: B, version: 2 }), token: TOKEN };
    expect(ackRotate(good, sent)).toMatchObject({ ok: true, token: TOKEN });
    expect(ackRotate({ ...good, token: undefined, replay: true }, sent)).toMatchObject({ ok: true, token: null });
    for (const bad of [{ ...good, previous: row() }, { ...good, previous: row({ revoked_at: "x" }) }, { ...good, credential: row({ id: A, rotated_from: A }) }, { ...good, credential: row({ id: B }) }, { ...good, previous: row({ revoked_at: "2026-11-18T01:00:00Z", replaced_by: B, version: 5 }) },
      { ...good, token: undefined }, { ...good, credential: row({ id: B, rotated_from: A, scopes: ["state:read", "live:control"] }) }, { ok: true }]) expect(ackRotate(bad, sent).ok).toBe(false);
  });
  it("revoke: a revoked row of this id at version+1, or an honest already-revoked; never a bare ok or a contradictory row", () => {
    const sent = { id: A, version: 1 };
    expect(ackRevoke({ ok: true, credential: row({ revoked_at: "2026-11-18T01:00:00Z", version: 2 }) }, sent)).toMatchObject({ ok: true, already: false });
    expect(ackRevoke({ ok: true, alreadyRevoked: true, credential: row({ revoked_at: "2026-11-18T01:00:00Z", version: 4 }) }, sent)).toMatchObject({ ok: true, already: true });
    for (const bad of [{ ok: true }, { ok: true, credential: row() }, { ok: true, credential: row({ id: B, revoked_at: "2026-11-18T01:00:00Z", version: 2 }) }, { ok: true, credential: row({ revoked_at: "2026-11-18T01:00:00Z", version: 9 }) }]) expect(ackRevoke(bad, sent).ok).toBe(false);
  });
  it("rename: the same id, the new label and version+1", () => {
    const sent = { id: A, version: 1, label: "New" };
    expect(ackRename({ ok: true, credential: row({ label: "New", version: 2 }) }, sent).ok).toBe(true);
    for (const bad of [{ ok: true }, { ok: true, credential: row({ label: "Old", version: 2 }) }, { ok: true, credential: row({ label: "New", version: 1 }) }, { ok: true, credential: row({ id: B, label: "New", version: 2 }) }, { ok: true, credential: row({ label: "New", version: 2, revoked_at: "2026-11-18T00:00:00Z" }) }]) expect(ackRename(bad, sent).ok).toBe(false);
  });
});

describe("validateLabel and the read-only test observation", () => {
  it("validates", () => { expect(validateLabel("  ")).toMatch(/Give it a name/); expect(validateLabel("x".repeat(81))).toMatch(/80/); expect(validateLabel("a\nb")).toMatch(/control/); expect(validateLabel(" FOH ")).toBeNull(); });
  it("claims only what was observed", () => {
    const ok = parseStateObservation(200, { ok: true, apiVersion: 1, observedAt: "2026-11-18T12:00:00Z", stateVersion: 3, liveStatus: "idle" }, 1);
    expect(ok).toMatchObject({ phase: "ok", stateVersion: 3, liveStatus: "idle" }); expect(ok.message).not.toMatch(/connected|ready/i);
    expect(parseStateObservation(401, null, 1).phase).toBe("denied");
    expect(parseStateObservation(429, null, 1).phase).toBe("limited");
    expect(parseStateObservation(503, null, 1).phase).toBe("unavailable");
    expect(parseStateObservation(200, { ok: true }, 1).phase).toBe("bad");
    expect(parseStateObservation(200, { ok: true, apiVersion: 2, observedAt: "2026-11-18T12:00:00Z", stateVersion: 3, liveStatus: "idle" }, 1).phase).toBe("bad");
  });
});
