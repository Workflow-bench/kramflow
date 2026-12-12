import { describe, expect, it } from "vitest";
import { crossSiteRefusal } from "./cross-site";

const base = { method: "POST", pathname: "/api/events/e1/settings", host: "www.kramflow.me", origin: null as string | null, secFetchSite: null as string | null };

describe("crossSiteRefusal", () => {
  it("allows same-origin browser writes", () => {
    expect(crossSiteRefusal({ ...base, origin: "https://www.kramflow.me", secFetchSite: "same-origin" })).toBeNull();
  });
  it("allows requests with no browser markers (servers, scripts, older clients)", () => {
    expect(crossSiteRefusal(base)).toBeNull();
  });
  it("refuses a write another site's page makes", () => {
    expect(crossSiteRefusal({ ...base, origin: "https://evil.example", secFetchSite: "cross-site" })).toBe("cross_site");
    expect(crossSiteRefusal({ ...base, origin: "https://evil.example" })).toBe("cross_origin");
    expect(crossSiteRefusal({ ...base, origin: "https://www.kramflow.me.evil.example" })).toBe("cross_origin");
    expect(crossSiteRefusal({ ...base, origin: "null" })).toBe("opaque_origin");
    expect(crossSiteRefusal({ ...base, origin: "not a url" })).toBe("bad_origin");
  });
  it("refuses DELETE, PATCH and PUT the same way", () => {
    for (const method of ["DELETE", "PATCH", "PUT"]) expect(crossSiteRefusal({ ...base, method, origin: "https://evil.example" })).toBe("cross_origin");
  });
  it("leaves reads, pages and key- or signature-authenticated endpoints alone", () => {
    expect(crossSiteRefusal({ ...base, method: "GET", origin: "https://evil.example", secFetchSite: "cross-site" })).toBeNull();
    expect(crossSiteRefusal({ ...base, pathname: "/login", origin: "https://evil.example" })).toBeNull();
    expect(crossSiteRefusal({ ...base, pathname: "/api/v1/events/e1/live", origin: "https://evil.example", secFetchSite: "cross-site" })).toBeNull();
    expect(crossSiteRefusal({ ...base, pathname: "/api/events/e1/connectors/c1/webhook", secFetchSite: "cross-site" })).toBeNull();
  });
  it("does not exempt look-alike paths", () => {
    expect(crossSiteRefusal({ ...base, pathname: "/api/events/e1/connectors/c1/webhook/x", origin: "https://evil.example" })).toBe("cross_origin");
    expect(crossSiteRefusal({ ...base, pathname: "/api/v1x/thing", origin: "https://evil.example" })).toBe("cross_origin");
  });
  it("compares host and port exactly, case-insensitively", () => {
    expect(crossSiteRefusal({ ...base, host: "localhost:3000", origin: "http://localhost:3000" })).toBeNull();
    expect(crossSiteRefusal({ ...base, host: "localhost:3000", origin: "http://localhost:4000" })).toBe("cross_origin");
    expect(crossSiteRefusal({ ...base, host: "WWW.kramflow.me", origin: "https://www.KRAMFLOW.me" })).toBeNull();
  });
});
