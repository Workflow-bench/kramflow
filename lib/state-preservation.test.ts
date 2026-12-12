import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// KF-255: a routine refresh that fails must not blank the clock, the cue or the instructions. SOURCE-LEVEL checks of the three places
// that fetch live data (the live-state store, the shared plan store, the display poll), plus what their consumers do with an error.
// The store's behaviour is also tested for real in lib/store-sync.test.ts. These do not prove the browser UI (the mounted suites do).
const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");
const between = (s: string, a: string, b: string) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));

describe("failed refreshes keep what is known", () => {
  it("the live-state store's failure path never assigns cachedState, and says the refresh failed", () => {
    const catchBlock = between(read("lib/store.tsx"), "async function hydrate", "async function openLiveStateChannel");
    const failure = catchBlock.slice(catchBlock.indexOf("} catch (err)"));
    expect(failure).not.toMatch(/cachedState\s*=/);
    expect(failure).toContain("Showing the last state this screen received");
  });
  it("the plan store's failure path never empties the list, and says the refresh failed", () => {
    const failure = between(read("lib/use-sessions.ts"), "} catch (err)", "} finally");
    expect(failure).not.toMatch(/cachedSessions\s*=/);
    expect(failure).toContain("Showing the last version this screen received");
  });
  it("the display poll's failure path sets an error and a connection status but never clears sessions or live state", () => {
    const src = read("lib/use-display-view.ts");
    const failure = src.slice(src.indexOf("} catch {", src.indexOf("recordSuccess();")));
    expect(failure.slice(0, 400)).not.toMatch(/setSessions|setLiveState/);
    expect(src.slice(src.indexOf("if (!data.ok) {"), src.indexOf("setSessions(data.sessions"))).not.toMatch(/setSessions|setLiveState/);
  });
  it("the display screens read status and timestamps, and do not blank their content on a network error", () => {
    for (const f of ["app/presenter/presenter-display-client.tsx", "app/green-room/green-room-display-client.tsx", "app/av/av-display-client.tsx", "app/general/general-display-client.tsx"]) {
      const src = read(f);
      expect(src, f).toContain("connectionStatus");
      expect(src, f).not.toMatch(/useDisplayView\([^)]*\)[^;]*\berror\b/);
    }
  });
});
