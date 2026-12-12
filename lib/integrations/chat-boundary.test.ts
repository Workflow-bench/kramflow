import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LINKABLE_PATHS } from "./chat-text";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

// Settings 09: the boundary of this slice, held by source audits (the existing outbox/live-path audit in lib/server/outbox.test.ts is retained unchanged and still passes).
describe("Chat updates preview boundary (Settings 09 / U04 U06)", () => {
  const FILES = ["app/api/events/[eventId]/updates/route.ts", "lib/integrations/chat-preview-build.ts", "lib/integrations/chat-preview.ts", "lib/integrations/chat-text.ts", "components/forms/use-chat-updates.ts", "components/forms/chat-updates-panel.tsx"];
  it("none of the preview's files reads stored data, enqueues, or can reach a provider", () => {
    for (const f of FILES) {
      const t = read(f).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const bad of ["supabaseAdmin", "supabase", "@/lib/server/outbox", "enqueue(", "sendBeacon", "XMLHttpRequest", "WebSocket", "EventSource", "method: \"POST\"", "method: \"PUT\"", "method: \"PATCH\"", "method: \"DELETE\"", "hooks.slack.com", "webhook.office.com", "localStorage", "sessionStorage", "process.env"]) expect(t, `${f}: ${bad}`).not.toContain(bad);
    }
    // The only network call of the client is the bounded read of this one route.
    expect(read("components/forms/use-chat-updates.ts").match(/boundedRead\(/g)).toHaveLength(1);
    expect(read("components/forms/use-chat-updates.ts")).not.toMatch(/\bfetch\(/);
  });
  it("the preview has no Send, Save, Enable or Test control and no input for an address or secret", () => {
    const t = read("components/forms/chat-updates-panel.tsx");
    expect(t).not.toMatch(/<input\b/);
    expect(t).not.toMatch(/<(?:Button|button)\b[^>]*>\s*(Send|Save|Enable|Turn on|Test|Connect)\b/);
    expect(t).not.toMatch(/type="submit"|<form\b/);
  });
  it("every linkable destination is a real page of the app (read from the route tree), so no example points at a missing route", () => {
    for (const p of LINKABLE_PATHS) expect(existsSync(path.join(root, "app/e/[eventId]", p, "page.tsx")) || existsSync(path.join(root, "app/e/[eventId]", p, "route.ts")), p).toBe(true);
    expect(existsSync(path.join(root, "app/e/[eventId]/plan"))).toBe(false); // the old link was never a route, and none was added to hide that
  });
  it("the Chat reader is its own: the settings page holds it above the section switcher and does not use the shared reader", () => {
    const page = read("app/e/[eventId]/settings/page.tsx");
    expect(page).toContain("useChatUpdates(eventId)");
    expect(page).toContain("<ChatUpdatesPanel d={chat}");
    expect(page).not.toContain("UpdatesPanel eventId");
    expect(read("components/forms/use-chat-updates.ts")).not.toContain("access-status-panels");
  });
  it("Signed-in devices left the old shared reader in Settings 10: it has its own account-bound reader, and Chat updates still imports nothing from it", () => {
    expect(existsSync(path.join(root, "components/forms/access-status-panels.tsx"))).toBe(false);
    const page = read("app/e/[eventId]/settings/page.tsx");
    expect(page).toContain("<AccountSafetyPanel d={account}");
    expect(page).not.toContain("SessionsPanel");
    expect(read("components/forms/use-chat-updates.ts")).not.toContain("account-sessions");
  });

});
