import { describe, expect, it } from "vitest";
import { confirmsEvent } from "./event-access-confirm";

const ID = "879eb522-4c72-454a-9988-ae525202a838";

describe("confirmsEvent (review R3-F1)", () => {
  it("accepts only the success envelope naming the event asked for", () => {
    expect(confirmsEvent({ ok: true, event: { id: ID, name: "Gala" } }, ID)).toBe(true);
    expect(confirmsEvent({ ok: true, event: { id: ID } }, ID.toUpperCase())).toBe(true);
    expect(confirmsEvent({ ok: true, event: { id: "event-1" } }, "event-1")).toBe(true);
  });
  it.each([
    ["null", null],
    ["a string", "ok"],
    ["an array", []],
    ["an empty object", {}],
    ["ok without an event", { ok: true }],
    ["an event without ok", { event: { id: ID } }],
    ["ok false", { ok: false, event: { id: ID } }],
    ["ok as a string", { ok: "true", event: { id: ID } }],
    ["an error envelope", { error: "Event read unavailable" }],
    ["a contradictory envelope", { ok: true, error: "failed", event: { id: ID } }],
    ["a null event", { ok: true, event: null }],
    ["an array event", { ok: true, event: [{ id: ID }] }],
    ["an event without id", { ok: true, event: { name: "Gala" } }],
    ["a non-string id", { ok: true, event: { id: 7 } }],
    ["another event", { ok: true, event: { id: "11111111-2222-4333-8444-555555555555" } }],
  ])("rejects %s", (_label, body) => {
    expect(confirmsEvent(body, ID)).toBe(false);
  });
  it("does not fold case for ids that are not uuids", () => {
    expect(confirmsEvent({ ok: true, event: { id: "EVENT-1" } }, "event-1")).toBe(false);
  });
});
