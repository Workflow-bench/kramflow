import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { egressGet, EgressRefused, type EgressDeps } from "./egress";
import { depsWith } from "./connectors";

const req = (o = {}) => ({ host: "api.example", path: "/feed", headers: { Authorization: "Bearer synthetic" }, signal: new AbortController().signal, maxBytes: 100, ...o });
const fakeDeps = (answers: string[], connect = vi.fn(async () => ({ status: 200, headers: {}, body: "{}" }))): EgressDeps & { connect: typeof connect } => ({ resolve: async () => answers, connect });

describe("egress (fake DNS and fake socket only; nothing leaves the process)", () => {
  it("a hostname that RESOLVES to an internal address is refused before any connection or header leaves", async () => {
    for (const bad of [["127.0.0.1"], ["169.254.169.254"], ["::1"], ["10.0.0.5"], ["8.8.8.8", "192.168.1.9"], ["::ffff:10.0.0.1"]]) {
      const d = fakeDeps(bad);
      await expect(egressGet(d, req())).rejects.toBeInstanceOf(EgressRefused);
      expect(d.connect).not.toHaveBeenCalled();
    }
  });
  it("connects to the validated address itself, not to the name (so a later DNS answer cannot rebind it)", async () => {
    const d = fakeDeps(["93.184.216.34"]);
    await egressGet(d, req());
    expect(d.connect).toHaveBeenCalledTimes(1);
    expect((d.connect.mock.calls[0] as unknown[])[0]).toBe("93.184.216.34");
  });
  it("tries the next validated address when one fails, and is bounded", async () => {
    const connect = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce({ status: 200, headers: {}, body: "{}" });
    const r = await egressGet(fakeDeps(["93.184.216.34", "93.184.216.35"], connect as never), req());
    expect(r.status).toBe(200);
    const all = vi.fn().mockRejectedValue(new Error("down"));
    await expect(egressGet(fakeDeps(Array.from({ length: 9 }, (_, i) => `93.184.216.${i + 1}`), all as never), req())).rejects.toMatchObject({ reason: "all_failed" });
    expect(all).toHaveBeenCalledTimes(4);
  });
  it("the connector transport reports a blocked destination without the address, name or secret", async () => {
    const deps = depsWith(fakeDeps(["10.0.0.1"]));
    await expect(deps.fetch("https://api.example/feed", { headers: { Authorization: "Bearer synthetic" }, signal: new AbortController().signal })).rejects.toThrow("blocked_destination");
  });
  it("a redirect answer is passed through as a status so the adapter can refuse it", async () => {
    const deps = depsWith(fakeDeps(["93.184.216.34"], vi.fn(async () => ({ status: 302, headers: { location: "https://169.254.169.254/" }, body: "" }))));
    const r = await deps.fetch("https://api.example/feed", { headers: {}, signal: new AbortController().signal });
    expect(r.status).toBe(302);
  });
});
