import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

// Release candidate: the enforced policy is the narrow, load-safe subset; the full policy stays report-only.
describe("security headers", () => {
  it("enforces framing, plugin, base and form-target limits and keeps the full policy report-only", async () => {
    const rules = await nextConfig.headers!();
    const all = rules.find((r) => r.source === "/:path*")!.headers;
    const get = (k: string) => all.find((h) => h.key === k)?.value;
    expect(get("Content-Security-Policy")).toBe("frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'");
    expect(get("Content-Security-Policy")).not.toMatch(/script-src|style-src|connect-src|default-src/);
    expect(get("Content-Security-Policy-Report-Only")).toMatch(/default-src 'self'/);
    expect(get("X-Frame-Options")).toBe("SAMEORIGIN");
  });
});
