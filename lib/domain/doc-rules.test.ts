import { describe, expect, it } from "vitest";
import { accessFreshness, ackStatus, currentVersions, mediaUsage, pastRetention, providerOf } from "./doc-rules";

const NOW = Date.parse("2026-11-10T12:00:00Z");
describe("providerOf (KF-232)", () => {
  it("recognises established storage and does not trust look-alike hosts", () => {
    expect(providerOf("https://drive.google.com/file/d/1")).toBe("google_drive");
    expect(providerOf("https://www.dropbox.com/s/x")).toBe("dropbox");
    expect(providerOf("https://acme.sharepoint.com/x")).toBe("sharepoint");
    expect(providerOf("https://evil.example.com/dropbox.com")).toBe("other");
    expect(providerOf("https://notdropbox.com/x")).toBe("other");
    expect(providerOf("not a url")).toBe("other");
    expect(providerOf(undefined)).toBe("none");
  });
});
describe("accessFreshness (KF-232)", () => {
  it("never checked, fresh, aging, old, and a failed check reads as failed", () => {
    expect(accessFreshness(undefined, "unchecked", NOW).state).toBe("never");
    expect(accessFreshness("2026-11-10T08:00:00Z", "yes", NOW)).toMatchObject({ state: "fresh", text: "Checked today: opens for people." });
    expect(accessFreshness("2026-10-25T00:00:00Z", "yes", NOW).state).toBe("aging");
    expect(accessFreshness("2026-09-01T00:00:00Z", "yes", NOW).state).toBe("old");
    expect(accessFreshness("2026-11-09T00:00:00Z", "no", NOW).text).toContain("did NOT open");
  });
});
describe("versions and acknowledgement (KF-233)", () => {
  const docs = [{ id: "a", title: "Stage plot", version: "1", state: "approved" }, { id: "b", title: "Stage plot", version: "2", state: "approved", supersedes: "a" }, { id: "c", title: "Input list", version: "3", state: "draft" }];
  it("only the newest approved version is current; the replaced one is listed as replaced", () => {
    const v = currentVersions(docs);
    expect(v.current.map((d) => d.id)).toEqual(["b"]);
    expect(v.replaced.map((d) => d.id)).toEqual(["a"]);
  });
  it("who still has to acknowledge this version, ignoring acknowledgements of an older one", () => {
    const d = { ...docs[1], requiresAck: ["Ana", "Bo"] };
    expect(ackStatus(d, [{ label: "ana", version: "2" }, { label: "Bo", version: "1" }])).toEqual({ done: ["Ana"], waiting: ["Bo"] });
  });
});
describe("retention (KF-234)", () => {
  it("lists documents past keep-until for a person to remove or extend", () => {
    expect(pastRetention([{ id: "a", title: "x", version: "1", state: "approved", retainUntil: "2026-11-01T00:00:00Z" }, { id: "b", title: "y", version: "1", state: "approved", retainUntil: "2026-12-01T00:00:00Z" }, { id: "c", title: "z", version: "1", state: "approved" }], NOW).map((d) => d.id)).toEqual(["a"]);
  });
});
describe("mediaUsage (KF-231)", () => {
  const reqs = [{ id: "r1", title: "Opening video", mediaAssetId: "m1", scopeLevel: "cue", scopeId: "c1", criticality: "critical" }, { id: "r2", title: "Loop", mediaAssetId: "m1", scopeLevel: "show", scopeId: "s1", criticality: "optional" }, { id: "r3", title: "Other", mediaAssetId: "m2", scopeLevel: "cue", scopeId: "c2", criticality: "critical" }];
  it("says where a file is used and that it is a backup, before it is replaced or archived", () => {
    const u = mediaUsage("m1", reqs, [{ assetId: "m3", backupAssetId: "m1" }, { assetId: "m1", destination: "main_screen" }]);
    expect(u.refs.map((r) => r.requirementId)).toEqual(["r1", "r2"]);
    expect(u.backupFor).toEqual(["m3"]);
    expect(u.destinations).toEqual(["main_screen"]);
    expect(u.sentence).toContain("Used by 2 requirements (1 critical)");
    expect(u.sentence).toContain("approved backup for 1 other file");
  });
  it("says plainly when nothing uses it", () => {
    expect(mediaUsage("zzz", reqs, []).sentence).toBe("Nothing in the plan uses this file.");
  });
});
