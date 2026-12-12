import { describe, expect, it } from "vitest";
import { parseMetadataObject, accountToDraft, accountToWire, canonicalMetadata, decodeMetadataBaseline, encodeMetadataBaseline, mergeEdits, metaToDraft, parseAccountAck, parseAccountRead, parseMetadataRead, parseOwnership, safeHttpUrl, validateAccountDraft } from "@/lib/domain/defaults-contract";

describe("account defaults contract: absent is not null", () => {
  const ready = { ok: true, enabled: true, defaults: { timezone: "UTC", timeFormat: "24h" }, version: 2 };
  it("a complete read is ready; the 'no row yet' shape is version 0 with both null", () => {
    expect(parseAccountRead(ready)).toEqual({ kind: "ready", defaults: { timezone: "UTC", timeFormat: "24h" }, version: 2 });
    expect(parseAccountRead({ ok: true, enabled: true, defaults: { timezone: null, timeFormat: null }, version: 0 })).toEqual({ kind: "ready", defaults: { timezone: null, timeFormat: null }, version: 0 });
  });
  it("not installed is its own valid shape", () => expect(parseAccountRead({ ok: true, enabled: false })).toEqual({ kind: "off" }));
  it("everything else is not a read: error bodies, missing enabled, missing keys, missing or bad version, unknown zone or format", () => {
    for (const j of [null, "x", { ok: false }, { ok: true }, { ok: true, enabled: "yes" }, { ok: true, enabled: true, version: 1 }, { ok: true, enabled: true, defaults: {}, version: 1 },
      { ok: true, enabled: true, defaults: { timezone: "UTC" }, version: 1 }, { ok: true, enabled: true, defaults: { timeFormat: "12h" }, version: 1 }, { ...ready, version: undefined }, { ...ready, version: -1 },
      { ...ready, version: 1.5 }, { ...ready, version: "2" }, { ...ready, defaults: { timezone: "Mars/Olympus", timeFormat: "12h" } }, { ...ready, defaults: { timezone: "UTC", timeFormat: "25h" } }]) expect(parseAccountRead(j)).toBeNull();
  });
  it("an acknowledgement needs ok, the complete stored values and a version of at least 1: {ok:true} alone is not a save", () => {
    expect(parseAccountAck({ ok: true })).toBeNull();
    expect(parseAccountAck({ ok: true, defaults: { timezone: "UTC", timeFormat: null } })).toBeNull();
    expect(parseAccountAck({ ok: true, defaults: { timezone: "UTC" }, version: 1 })).toBeNull();
    expect(parseAccountAck({ ok: true, defaults: { timezone: "UTC", timeFormat: null }, version: 0 })).toBeNull();
    expect(parseAccountAck({ ok: true, defaults: { timezone: "UTC", timeFormat: null }, version: 1 })).toEqual({ defaults: { timezone: "UTC", timeFormat: null }, version: 1 });
  });
  it("drafts round-trip and are validated", () => {
    expect(accountToWire(accountToDraft({ timezone: null, timeFormat: null }))).toEqual({ timezone: null, timeFormat: null });
    expect(validateAccountDraft({ timezone: "Mars/Olympus", timeFormat: "" }).timezone).toBeTruthy();
    expect(validateAccountDraft({ timezone: "UTC", timeFormat: "" })).toEqual({});
  });
});

describe("event metadata contract", () => {
  const ev = (o: Record<string, unknown>) => ({ id: "e1", name: "G", event_date: null, venue: null, timezone: null, ...o });
  it("key absent = not installed; null or {} = nothing set; a set object reads", () => {
    expect(parseMetadataRead(ev({}), "e1")).toEqual({ kind: "off" });
    expect(parseMetadataRead(ev({ metadata: null }), "e1")).toEqual({ kind: "ready", metadata: {}, raw: null });
    expect(parseMetadataRead(ev({ metadata: {} }), "e1")).toEqual({ kind: "ready", metadata: {}, raw: {} });
    expect(parseMetadataRead(ev({ metadata: { clientRef: "A", labels: ["x"] } }), "e1")).toMatchObject({ kind: "ready", metadata: { clientRef: "A", labels: ["x"] } });
  });
  it("a partial event row is not 'not installed': only a complete row without the metadata key is", () => {
    expect(parseMetadataRead({ id: "e1", name: "G" }, "e1")).toBeNull();
    expect(parseMetadataRead({ id: "e1", name: "G", metadata: {} }, "e1")).toBeNull();
    expect(parseMetadataRead({ id: "e1", name: "G", event_date: null, venue: null }, "e1")).toBeNull();
  });
  it("another event, wrong types and keys the server never stores are not a read", () => {
    expect(parseMetadataRead({ id: "e2", metadata: {} }, "e1")).toBeNull();
    expect(parseMetadataRead(ev({ metadata: "x" }), "e1")).toBeNull();
    expect(parseMetadataRead(ev({ metadata: [] }), "e1")).toBeNull();
    expect(parseMetadataRead(ev({ metadata: { clientRef: 5 } }), "e1")).toBeNull();
    expect(parseMetadataRead(ev({ metadata: { labels: "a,b" } }), "e1")).toBeNull();
    expect(parseMetadataRead(ev({ metadata: { labels: [1] } }), "e1")).toBeNull();
    expect(parseMetadataRead(ev({ metadata: { other: "x" } }), "e1")).toBeNull();
    expect(parseMetadataRead(undefined, "e1")).toBeNull();
  });
  it("the canonical value is what the server validator stores; field errors come back by field", () => {
    const d = { ...metaToDraft({}), clientRef: "  ACME  ", labels: "a, b,, a", brandColor: "#ABCDEF" };
    expect(canonicalMetadata(d)).toEqual({ ok: true, value: { clientRef: "ACME", labels: ["a", "b"], brandColor: "#abcdef" } });
    const bad = canonicalMetadata({ ...d, brandColor: "red", notes: "n".repeat(501) });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.errors).sort()).toEqual(["brandColor", "notes"]);
  });
  it("the baseline header round-trips an object, null and non-ASCII, and refuses garbage", () => {
    for (const raw of [{ clientRef: "Ünï 😀", labels: ["a"] }, null, {}]) { const enc = encodeMetadataBaseline(raw); expect(/^[A-Za-z0-9_-]+$/.test(enc)).toBe(true); expect(decodeMetadataBaseline(enc)).toEqual({ ok: true, raw }); }
    expect(decodeMetadataBaseline("%%%")).toEqual({ ok: false });
    expect(decodeMetadataBaseline(null)).toEqual({ ok: false });
    expect(decodeMetadataBaseline(btoa(JSON.stringify({ x: 1 })))).toEqual({ ok: false });
  });
});

describe("metadata value", () => {
  it("null and objects with right types are valid; the rest is not", () => {
    expect(parseMetadataObject(null)).toEqual({ metadata: {}, raw: null });
    expect(parseMetadataObject({ clientRef: "A", labels: [] })).toMatchObject({ metadata: { clientRef: "A", labels: [] } });
    for (const bad of [undefined, "x", [], { clientRef: 1 }, { other: "x" }, { labels: "a" }]) expect(parseMetadataObject(bad)).toBeNull();
  });
});

describe("keep my edits", () => {
  it("edits stay mine, untouched fields take the stored value", () => {
    expect(mergeEdits({ a: "mine", b: "old" }, { a: "old", b: "old" }, { a: "theirs", b: "theirs b" })).toEqual({ a: "mine", b: "theirs b" });
    expect(mergeEdits({ a: "old", b: "old" }, { a: "old", b: "old" }, { a: "t", b: "t" })).toEqual({ a: "t", b: "t" });
  });
});

describe("ownership contract", () => {
  const g = { group: "people", label: "People", local: 1, sentence: "s", available: true, external: [{ system: "Sheet", records: 2, stale: 0, neverRead: 1, example: "https://a.test/x" }] };
  it("a complete report reads; links are kept only when http(s)", () => {
    const r = parseOwnership({ ok: true, readiness: true, groups: [g, { ...g, group: "media", external: [{ ...g.external[0], example: "javascript:alert(1)" }] }] });
    expect(r!.groups[0].external[0].example).toBe("https://a.test/x");
    expect(r!.groups[1].external[0].example).toBeNull();
  });
  it("malformed reports are not reports and never throw", () => {
    for (const j of [null, {}, { ok: true }, { ok: true, readiness: "yes", groups: [] }, { ok: true, readiness: true, groups: "x" }, { ok: true, readiness: true, groups: [null] }, { ok: true, readiness: true, groups: [{ ...g, available: undefined }] },
      { ok: true, readiness: true, groups: [{ ...g, local: -1 }] }, { ok: true, readiness: true, groups: [{ ...g, external: [{ system: 3 }] }] }, { ok: true, readiness: true, groups: [{ ...g, external: "x" }] }]) expect(parseOwnership(j)).toBeNull();
  });
  it("safeHttpUrl", () => {
    expect(safeHttpUrl("http://x.test")).toBe("http://x.test/");
    for (const bad of ["javascript:1", "data:x", "file:///a", "//x.test", "x.test", "", null, 5, "https://" + "a".repeat(2100)]) expect(safeHttpUrl(bad)).toBeNull();
  });
});
