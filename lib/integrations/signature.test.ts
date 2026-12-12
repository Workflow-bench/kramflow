import { describe, expect, it } from "vitest";
import { signatureHeader, verifySignature } from "./signature";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const body = '{"id":"evt_1","type":"event.updated"}';
describe("verifySignature (KF-305)", () => {
  it("accepts a correct, fresh signature", () => {
    expect(verifySignature({ header: signatureHeader("s3cret", NOW, body), rawBody: body, secrets: ["s3cret"], nowMs: NOW })).toEqual({ ok: true });
  });
  it("refuses a wrong secret, an altered body, a missing header and no configured secret, with a reason for logs only", () => {
    const h = signatureHeader("s3cret", NOW, body);
    expect(verifySignature({ header: h, rawBody: body, secrets: ["other"], nowMs: NOW })).toEqual({ ok: false, reason: "mismatch" });
    expect(verifySignature({ header: h, rawBody: body + " ", secrets: ["s3cret"], nowMs: NOW })).toEqual({ ok: false, reason: "mismatch" });
    expect(verifySignature({ header: null, rawBody: body, secrets: ["s3cret"], nowMs: NOW })).toEqual({ ok: false, reason: "missing" });
    expect(verifySignature({ header: h, rawBody: body, secrets: [], nowMs: NOW })).toEqual({ ok: false, reason: "no-secret" });
    expect(verifySignature({ header: h, rawBody: body, secrets: [""], nowMs: NOW })).toEqual({ ok: false, reason: "no-secret" });
  });
  it("a captured request cannot be replayed later, and a far-future timestamp is also refused", () => {
    const h = signatureHeader("s3cret", NOW, body);
    expect(verifySignature({ header: h, rawBody: body, secrets: ["s3cret"], nowMs: NOW + 301_000 })).toEqual({ ok: false, reason: "stale" });
    expect(verifySignature({ header: h, rawBody: body, secrets: ["s3cret"], nowMs: NOW + 299_000 }).ok).toBe(true);
    expect(verifySignature({ header: signatureHeader("s3cret", NOW + 3_600_000, body), rawBody: body, secrets: ["s3cret"], nowMs: NOW })).toEqual({ ok: false, reason: "stale" });
  });
  it("malformed headers fail closed", () => {
    for (const h of ["", "t=abc,v1=zz", "v1=" + "a".repeat(64), "t=1760000000", "t=1760000000,v1=" + "g".repeat(64), "x".repeat(1001)]) expect(verifySignature({ header: h, rawBody: body, secrets: ["s3cret"], nowMs: NOW }).ok, h.slice(0, 20)).toBe(false);
  });
  it("a rotated secret works while both are configured", () => {
    const h = signatureHeader("old", NOW, body);
    expect(verifySignature({ header: h, rawBody: body, secrets: ["new", "old"], nowMs: NOW }).ok).toBe(true);
  });
});
