// Shared builder for the mounted authority harnesses (Run controls and Remote). Bundles one entry with the real
// store/command client/authority strip and replaces only the outside world (Supabase client, routing, event role,
// display engine, auth, shared sessions, fetch via fixture.ts). No server, database, display or broadcast.
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright-core";

const root = path.resolve(__dirname, "../..");

export const STUBS: Record<string, string> = {
  "next/navigation": `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/operator';export const useSearchParams=()=>new URLSearchParams();`,
  "@/lib/event-context": `export const useEventId=()=>window.__eventId||'event-1';export const useEventRole=()=>window.__cfg.role||'owner';export const useIsOwner=()=>(window.__cfg.role||'owner')==='owner';export const useCanEdit=()=>(window.__cfg.role||'owner')!=='viewer';export const useEventClock=()=>({timezone:window.__cfg.tz||undefined,timeFormat:window.__cfg.fmt||'12h'});export const useEventTimezone=()=>window.__cfg.tz||undefined;export const useCan=(c,sid)=>{const caps=window.__cfg.caps;const by=window.__cfg.byShow||{};if(caps)return caps.includes(c)||(!!sid&&(by[sid]||[]).includes(c));const r=window.__cfg.role||'owner';return r==='owner'&&true};export const useCanChecker=()=>(c,sid)=>{const caps=window.__cfg.caps;const by=window.__cfg.byShow||{};if(caps)return caps.includes(c)||(!!sid&&(by[sid]||[]).includes(c));return (window.__cfg.role||'owner')==='owner'};export const EventProvider=({children})=>children;export const EventRoleProvider=({children})=>children;`,
  "@/lib/supabase/client": `import {supabaseStub} from '@fixture';export const supabaseBrowser=()=>supabaseStub;export const realtimeReady=()=>Promise.resolve();`,
  "@/lib/display-engine/store": `export const useDisplayEngine=()=>({state:{registry:{},groups:[],speakerReady:{}},sendBroadcast:async(d)=>(window.__sendBroadcast?window.__sendBroadcast(d):new Response(JSON.stringify({ok:true,broadcast:{id:'b1'}}),{status:200})),setSpeakerReady(){}});export const useTransportStatus=()=>'live';export const targetMatchesDisplay=()=>false;export const __testing={};export const seedHarnessBroadcast=()=>{};export const HARNESS_EVENT_ID='h';export const HARNESS_TOKEN='h';`,
  "@/components/auth/auth-context": `export const useAuth=()=>({lock:async()=>true});export const AuthProvider=({children})=>children;`,
  "@/lib/use-sessions": `import {sessions} from '@fixture';export const useSessions=()=>(window.__cfg.noSessions?[]:sessions);export const useSessionsLoading=()=>!!window.__cfg.sessionsLoading;export const useSessionsRefreshError=()=>window.__cfg.planError||null;export const refetchSessions=async()=>{window.__refetches=(window.__refetches||0)+1;};`,
  "server-only": `export {};`,
};

const STUB_FILTER = /(^next\/navigation$|(^|\/)event-context$|(^|\/)supabase\/client$|^@\/lib\/display-engine\/store$|^@\/components\/auth\/auth-context$|^@\/lib\/use-sessions$|^server-only$)/;
const canon = (p: string) => (/(^|\/)event-context$/.test(p) ? "@/lib/event-context" : /(^|\/)supabase\/client$/.test(p) ? "@/lib/supabase/client" : /(^|\/)use-sessions$/.test(p) ? "@/lib/use-sessions" : p);

export interface Prepared {
  browser: Browser | null;
  skipReason: string | null;
  dir: string;
  close(): Promise<void>;
}

/** `entry` is relative to this folder, or absolute; `fixture` (the module the stubs call "@fixture") defaults to this folder's fixture.ts. */
export async function prepare(entry: string, fixture?: string): Promise<Prepared> {
  let browser: Browser | null = null;
  try {
    // QA_CHROMIUM_PATH lets a machine whose Playwright browser download is missing or a different revision use an installed Chrome.
    // Unset, this is the plain default launch.
    browser = await chromium.launch(process.env.QA_CHROMIUM_PATH ? { executablePath: process.env.QA_CHROMIUM_PATH } : undefined);
  } catch (e) {
    return { browser: null, skipReason: `Chromium could not launch here (${String(e).split("\n")[0]})`, dir: "", close: async () => {} };
  }
  const dir = mkdtempSync(path.join(tmpdir(), "run-authority-"));
  const req = createRequire(path.join(root, "package.json"));
  const css = await req("postcss")([req("@tailwindcss/postcss")({ base: root, optimize: false })]).process(readFileSync(path.join(root, "app/globals.css"), "utf8"), { from: path.join(root, "app/globals.css") });
  writeFileSync(path.join(dir, "style.css"), css.css);
  await build({
    entryPoints: [path.isAbsolute(entry) ? entry : path.join(__dirname, entry)],
    outfile: path.join(dir, "bundle.js"),
    bundle: true, format: "iife", jsx: "automatic", logLevel: "silent", external: ["node:*"], // server modules that import node builtins are bundled but their builtin code paths are never run in the page
    nodePaths: [path.join(root, "node_modules")],
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: 'var process={env:{NODE_ENV:"development"}};' },
    plugins: [{
      name: "alias",
      setup(b) {
        b.onResolve({ filter: STUB_FILTER }, (a) => ({ path: canon(a.path), namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[a.path], loader: "js", resolveDir: root }));
        b.onResolve({ filter: /^@fixture$/ }, () => ({ path: fixture ?? path.join(__dirname, "fixture.ts") }));
        b.onResolve({ filter: /^@\// }, (a) => b.resolve("./" + a.path.slice(2), { resolveDir: root, kind: a.kind }));
      },
    }],
  });
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css"><div id="root"></div><script>window.__cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));</script><script src="bundle.js"></script>');
  return { browser, skipReason: null, dir, close: () => browser!.close() };
}
