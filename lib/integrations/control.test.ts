import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { advance, arm, type Receipt, type Stage, armingState, authorizeControl, CONTROL_ADAPTERS_ENABLED, disarm, newPairing, redeemPairing, settle, validateAdapterConfig, type AdapterConfig, type Arming, type ControlRequest } from "./control";

const NOW = 1_800_000_000_000;
const cfg: AdapterConfig = { kind: "webhook", label: "Pilot", targetHost: "hooks.venue.example", allowedHosts: ["hooks.venue.example"], commands: { go: "next", pause: "hold" } };
const armed = (o: Partial<Parameters<typeof arm>[0]> = {}): Arming => { const a = arm({ runId: "run-1", issueVersion: 3, commands: ["next", "hold"], armedBy: "u1", nowMs: NOW, minutes: 30, ...o }); if ("error" in a) throw new Error(a.error); return a; };
const req = (o: Partial<ControlRequest> = {}): ControlRequest => ({ command: "go", commandId: "0123456789abcdef", actorCan: true, leaseHolderIsActor: true, runId: "run-1", issueVersion: 3, nowMs: NOW + 1000, ...o });
const on = (c = cfg, a: Arming | null = armed(), seen = new Set<string>(), r = req()) => authorizeControl(c, a, seen, r, true);

describe("nothing is switched on (KF-315)", () => {
  it("the flag is false, the default decision is disabled, and the external API still says coming_soon", () => {
    expect(CONTROL_ADAPTERS_ENABLED).toBe(false);
    expect(authorizeControl(cfg, armed(), new Set(), req())).toMatchObject({ allow: false, code: "disabled" });
    expect(readFileSync(join(process.cwd(), "app/api/v1/events/[eventId]/actions/[action]/route.ts"), "utf8")).toContain("coming_soon");
  });
  it("no application code imports the control gateway yet (the contract is not wired to the live handler)", () => {
    for (const f of ["lib/server/live-action.ts", "app/api/live/route.ts"]) expect(readFileSync(join(process.cwd(), f), "utf8")).not.toContain("integrations/control");
  });
});

describe("authorizeControl order (KF-316, 318)", () => {
  it("allows a mapped, armed, permitted, leased, fresh, first-time command", () => {
    expect(on()).toEqual({ allow: true, action: "next" });
  });
  it("each gate refuses on its own, and the earlier gate wins when several fail", () => {
    expect(on(cfg, armed(), new Set(), req({ actorCan: false }))).toMatchObject({ code: "not_permitted" });
    expect(on(cfg, armed(), new Set(), req({ leaseHolderIsActor: false }))).toMatchObject({ code: "no_lease" });
    expect(on(cfg, armed(), new Set(), req({ runId: "run-2" }))).toMatchObject({ code: "stale_run" });
    expect(on(cfg, armed(), new Set(), req({ issueVersion: 4 }))).toMatchObject({ code: "stale_run" });
    expect(on(cfg, armed(), new Set(["0123456789abcdef"]))).toMatchObject({ code: "duplicate" });
    expect(on(cfg, null)).toMatchObject({ code: "not_armed" });
    expect(on(cfg, armed(), new Set(), req({ nowMs: NOW + 31 * 60_000 }))).toMatchObject({ code: "not_armed" });
    expect(on(cfg, armed(), new Set(), req({ command: "reset" }))).toMatchObject({ code: "not_mapped" });
    expect(on(cfg, armed({ commands: ["hold"] }), new Set(), req({ command: "go" }))).toMatchObject({ code: "not_mapped" });
    expect(on(cfg, armed(), new Set(), req({ commandId: "x" }))).toMatchObject({ code: "bad_command_id" });
    expect(on(cfg, armed(), new Set(), req({ actorCan: false, leaseHolderIsActor: false }))).toMatchObject({ code: "not_permitted" });
  });
  it("a repeated delivery is answered as a duplicate and does not run twice", () => {
    const seen = new Set<string>();
    expect(on(cfg, armed(), seen).allow).toBe(true);
    seen.add("0123456789abcdef");
    expect(on(cfg, armed(), seen)).toMatchObject({ allow: false, code: "duplicate" });
  });
});

describe("arming (KF-318)", () => {
  it("is bound to the run and the issued version; either changing invalidates it; disarm and expiry end it", () => {
    const a = armed();
    expect(armingState(a, { runId: "run-1", issueVersion: 3, nowMs: NOW }).armed).toBe(true);
    expect(armingState(a, { runId: "run-9", issueVersion: 3, nowMs: NOW })).toMatchObject({ armed: false, why: expect.stringContaining("run changed") });
    expect(armingState(a, { runId: "run-1", issueVersion: 4, nowMs: NOW })).toMatchObject({ armed: false, why: expect.stringContaining("issued version") });
    expect(armingState(a, { runId: "run-1", issueVersion: 3, nowMs: NOW + 31 * 60_000 }).why).toContain("expired");
    expect(armingState(disarm(a, NOW + 5), { runId: "run-1", issueVersion: 3, nowMs: NOW + 10 }).why).toBe("Disarmed.");
    expect(armingState(null, { runId: null, issueVersion: null, nowMs: NOW }).armed).toBe(false);
  });
  it("needs a run, a bounded time and at least one real command", () => {
    expect(arm({ runId: "", issueVersion: 1, commands: ["next"], armedBy: "u", nowMs: NOW, minutes: 10 })).toHaveProperty("error");
    expect(arm({ runId: "r", issueVersion: 1, commands: ["next"], armedBy: "u", nowMs: NOW, minutes: 0 })).toHaveProperty("error");
    expect(arm({ runId: "r", issueVersion: 1, commands: ["next"], armedBy: "u", nowMs: NOW, minutes: 500 })).toHaveProperty("error");
    expect(arm({ runId: "r", issueVersion: 1, commands: ["jumpTo" as never], armedBy: "u", nowMs: NOW, minutes: 10 })).toHaveProperty("error");
  });
});

describe("receipts (KF-319)", () => {
  it("move one stage at a time; observed needs a device acknowledgement first", () => {
    const step = (from: Receipt | null, to: Stage, at: number) => { const x = advance(from, to, at); if ("error" in x) throw new Error(x.error); return x; };
    let r = step(null, "requested", 1);
    r = step(r, "accepted", 2);
    expect(advance(r, "observed", 3)).toHaveProperty("error");
    r = step(r, "sent", 3);
    expect(advance(r, "observed", 4)).toHaveProperty("error");
    r = step(r, "device_acknowledged", 4);
    expect((advance(r, "observed", 5) as { stage: string }).stage).toBe("observed");
  });
  it("sent with no answer by the deadline is unknown, not failed and not done; a late acknowledgement can still arrive", () => {
    const sent = { commandId: "c", stage: "sent" as const, atMs: NOW };
    expect(settle(sent, NOW + 1000).stage).toBe("sent");
    const u = settle(sent, NOW + 6000);
    expect(u.stage).toBe("unknown");
    expect(u.detail).toContain("unknown");
    expect((advance(u, "device_acknowledged", NOW + 7000) as { stage: string }).stage).toBe("device_acknowledged");
  });
});

describe("adapter setup (KF-317, 320)", () => {
  const base = { kind: "webhook", label: "Pilot", targetHost: "hooks.venue.example", allowedHosts: ["hooks.venue.example"], commands: { go: "next" } };
  it("accepts a public https-style host mapped to allowed actions only", () => {
    expect(validateAdapterConfig(base).ok).toBe(true);
  });
  it("refuses a LAN or loopback webhook target, a target outside the allow-list, and commands mapped to dangerous or unknown actions", () => {
    for (const host of ["192.168.1.20", "localhost", "printer.internal", "single"]) expect(validateAdapterConfig({ ...base, targetHost: host, allowedHosts: [host] }).ok, host).toBe(false);
    expect(validateAdapterConfig({ ...base, targetHost: "other.example" }).ok).toBe(false);
    for (const action of ["reset", "jumpTo", "finish", "rm -rf"]) expect(validateAdapterConfig({ ...base, commands: { go: action } }).ok, action).toBe(false);
    expect(validateAdapterConfig({ ...base, commands: { "Go Now!": "next" } }).ok).toBe(false);
    expect(validateAdapterConfig({ ...base, commands: {} }).ok).toBe(false);
  });
  it("a paired local adapter may target a local address; pairing codes work once, expire, and are stored only as a hash", () => {
    expect(validateAdapterConfig({ ...base, kind: "companion", targetHost: "192.168.1.20", allowedHosts: ["192.168.1.20"] }).ok).toBe(true);
    const p = newPairing(NOW);
    expect(JSON.stringify(p.hash)).not.toContain(p.code);
    expect(redeemPairing(p, p.code, NOW + 1000)).toBe(true);
    expect(redeemPairing({ ...p, usedAtMs: NOW + 500 }, p.code, NOW + 1000)).toBe(false);
    expect(redeemPairing(p, p.code, NOW + 11 * 60_000)).toBe(false);
    expect(redeemPairing(p, p.code === "000000" ? "000001" : "000000", NOW + 1000)).toBe(false);
    expect(redeemPairing(p, "abc", NOW)).toBe(false);
  });
});
