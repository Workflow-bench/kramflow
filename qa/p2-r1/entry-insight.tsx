import "./insight-fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { cfg, EVENT, sessions } from "./insight-fixture";
import { BriefView } from "@/components/insight/brief-view";
import { EffectiveAccessPanel } from "@/components/insight/effective-access-panel";
import { SupportContextPanel } from "@/components/insight/support-context-panel";
import { FreshnessQr } from "@/components/insight/freshness-qr";
import { NotifyDialog } from "@/components/cue-sheet/notify-dialog";
import { SessionLifecycleDialog } from "@/components/cue-sheet/session-lifecycle-dialog";
import { OperationalReports } from "@/components/insight/operational-reports";
import { RecordsView } from "@/components/records/records-view";
import { MutationProvider } from "@/components/cue-sheet/mutation-context";
import { recordOutcome } from "@/lib/support/outcome-log";

// Lets a test record command outcomes (class of command only, as the real recorder does) so the support summary can be read with recent actions present.
(window as unknown as { __record: typeof recordOutcome }).__record = recordOutcome;

const view = cfg.view ?? "brief";
const node =
  view === "brief" ? <BriefView eventId={EVENT} />
  : view === "reports" ? <OperationalReports eventId={EVENT} shows={[{ id: "s1", label: "Day 1 · Main" }]} />
  : view === "access" ? <EffectiveAccessPanel eventId={EVENT} />
  : view === "support" ? <SupportContextPanel eventId={EVENT} connection="connected" defaultOpen />
  : view === "qr" ? <div style={{ background: "#fff", color: "#000", padding: 16 }}><FreshnessQr eventId={EVENT} pack="cue-sheet" /></div>
  : view === "notify" ? <MutationProvider onApplied={() => {}}><NotifyDialog eventId={EVENT} cueIds={["c1"]} label="Opening" sessions={sessions} onClose={() => { (window as unknown as { __closed: boolean }).__closed = true; }} /></MutationProvider>
  : view === "archive" ? <MutationProvider onApplied={() => {}}><SessionLifecycleDialog open action="archive" sessionId="s1" sessionName="Day 1 Main" eventId={EVENT} onClose={() => {}} onDone={() => {}} /></MutationProvider>
  : <RecordsView eventId={EVENT} initialKind={cfg.kind ?? "notification"} />;
createRoot(document.getElementById("root")!).render(<StrictMode>{node}</StrictMode>);
