// Virtual modules replacing the app shell around the Plan page (routing, event role, live store, shared sessions
// store). Only these are faked; the Plan page, its form, controllers and server section logic are the real code.
export const STUBS: Record<string, string> = {
  "next/navigation": `export const useRouter=()=>({push(){},replace(){},refresh(){},back(){},forward(){},prefetch(){}});export const usePathname=()=>'/e/event-1/operator/cue-sheet';export const useSearchParams=()=>new URLSearchParams('session='+encodeURIComponent(window.__cfg.view));`,
  "@/lib/event-context": `export const useEventId=()=>'event-1';export const useCanEdit=()=>window.__cfg.role!=='viewer';export const useIsOwner=()=>window.__cfg.role!=='viewer';export const useEventRole=()=>window.__cfg.role||'owner';export const EventProvider=({children})=>children;export const EventRoleProvider=({children})=>children;export const useEventClock=()=>({timezone:undefined,timeFormat:'12h'});export const useEventTimezone=()=>undefined;export const EventClockProvider=({children})=>children;`,
  "@/lib/store": `export const useEventStore=()=>({state:{activeSessionId:window.__cfg.live||'',progressBySession:window.__cfg.live?{[window.__cfg.live]:{currentOrder:1}}:{},pausedAt:null,controllerId:null,controllerClaimedAt:null},resetSession(){},selectSession(){},claimControl(){}});export const useConnectionStatus=()=>'connected';`,
  "@/lib/use-control-lock": `export const useControlLock=()=>({lockedByOther:false});`,
  "@/components/operator/event-shell-header": `export const EventShellHeader=()=>null;`,
  "@/lib/use-sessions": `import {useSyncExternalStore} from 'react';import {sessionsFromDb,cfg} from '@fixture';
let snap=sessionsFromDb();const ls=new Set();
export const useSessions=()=>useSyncExternalStore(f=>(ls.add(f),()=>ls.delete(f)),()=>snap,()=>snap);
export const useSessionsLoading=()=>false;
export const refetchSessions=async()=>{ if(cfg.refetch==='stale') return; snap=sessionsFromDb(); ls.forEach(f=>f()); };`,
  "@/lib/supabase/client": `export const supabaseBrowser=()=>({channel:()=>({on(){return this},subscribe(){return this}}),removeChannel(){},from(){throw new Error('fixture: no database')}});`,
  "server-only": `export {};`,
};
