import { describe, expect, it } from "vitest";
import { redact, redactDeep } from "./redact";

describe("redaction by shape", () => {
  it("masks our credential tokens, bearer headers, JWTs, digests and key=value secrets", () => {
    const tok = "kf_live_" + "A".repeat(43);
    expect(redact(`Created credential ${tok} for Companion`)).toBe("Created credential kf_live_[redacted] for Companion");
    expect(redact("Authorization: Bearer abcdef1234567890xyz")).toContain("[redacted]");
    expect(redact("Authorization: Bearer abcdef1234567890xyz")).not.toContain("abcdef");
    expect(redact("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk ok")).toBe("jwt [redacted-jwt] ok");
    expect(redact(`hash ${"a".repeat(64)}`)).toBe("hash [redacted-digest]");
    expect(redact("password=hunter2 and token: abc123def")).toBe("password=[redacted] and token: [redacted]");
    expect(redact("sk-ant-api03-abcdefghijklmnopqrstuvwx")).toContain("[redacted-key]");
  });
  it("leaves ordinary audit text alone", () => {
    for (const t of ['Added "Welcome" to the cue sheet', "Invited pat@example.com as editor", "Issued plan version 3 (Rev B)", "Took control by takeover, from device abc123, reason: Tablet died [device op-me000001]"]) expect(redact(t)).toBe(t);
  });
  it("redactDeep masks secret-named keys and every nested string", () => {
    const out = redactDeep({ id: "c1", token: "kf_live_" + "B".repeat(20), nested: [{ note: "Bearer zzzzzzzzzzzz", token_hash: "x".repeat(64) }], label: "Companion" });
    expect(JSON.stringify(out)).not.toMatch(/kf_live_B|zzzzzzzzzzzz|x{64}/);
    expect(out).toMatchObject({ id: "c1", token: "[redacted]", label: "Companion" });
  });
});
