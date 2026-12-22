"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useEventId, useIsOwner } from "@/lib/event-context";
import { useConnectionStatus } from "@/lib/store";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { EventSettingsPanel, type SettingsSection } from "@/components/forms/event-settings-panel";
import { ConnectionsPanel, ConnectionNotices } from "@/components/forms/connections-panel";
import { useConnections } from "@/components/forms/use-connections";
import { EventDefaultsPanel, DefaultsNotices } from "@/components/forms/event-defaults-panel";
import { useDefaultsWorkspace, type Risk } from "@/components/forms/use-defaults-workspace";
import { FormFieldsPanel, FormFieldNotices } from "@/components/forms/form-fields-panel";
import { useFormFields } from "@/components/forms/use-form-fields";
import { DeviceControlPanel, DeviceControlNotices } from "@/components/forms/device-control-panel";
import { AccountSafetyPanel } from "@/components/forms/account-safety-panel";
import { useAccountSessions } from "@/components/forms/use-account-sessions";
import { ChatUpdatesPanel } from "@/components/forms/chat-updates-panel";
import { useChatUpdates } from "@/components/forms/use-chat-updates";
import { useEventSummary } from "@/lib/nav/event-summary";
import { useNavWorkspace } from "@/lib/nav/use-nav-workspace";
import { useAuditoriums } from "@/components/forms/use-auditoriums";
import { AuditoriumNotices } from "@/components/forms/auditoriums-section";
import { useEventDetails } from "@/components/forms/use-event-details";
import { useLeaveGuard } from "@/lib/nav/leave-guard";
import { useEventDanger } from "@/components/forms/use-event-danger";
import { KeepOnAccessLoss, useEventAccessLost } from "@/lib/event-access";
import { EventDangerDialogs, EventDangerNotices } from "@/components/forms/event-danger-ui";
import { useToast } from "@/components/ui/toast";
import { NavigationPrefsPanel } from "@/components/forms/navigation-prefs-panel";
import { AccessExplanation } from "@/components/forms/access-explanation";
import { useCollaborators } from "@/components/forms/use-collaborators";
import { CollaboratorNotices } from "@/components/forms/collaborators-section";
import { SupportContextPanel } from "@/components/insight/support-context-panel";
import { IntegrationCredentialsPanel, ExternalApiNotices } from "@/components/forms/integration-credentials-panel";
import { useExternalApi } from "@/components/forms/use-external-api";
import { useDeviceControl } from "@/components/forms/use-device-control";
import { SectionNavigation, type SectionNavItem } from "@/components/ui/section-navigation";

// Promoted out of the gear icon that used to live inside Cue Sheet's own
// header — collaborators/auditoriums/event details are properties of the
// event, not of the queue-editing screen, and checking who has access
// shouldn't require detouring through Cue Sheet first. Reachable as its
// own top-level destination regardless of which content screen is
// showing, the way StageTimer's Room menu works from the Controller no
// matter what's on screen. See kramflow_nav_layout_ground_up.md.
//
// This is a route, not a modal — EventSettingsPanel used to be shaped like
// one (a single boxed panel with a sticky "Close" footer, inherited from
// when it really was a modal body). EventNav + the event switcher in
// EventIdentity are already a complete way back to the rest of the event;
// a second, redundant "Close" button was removed along with the modal
// anatomy rather than kept as a safety net for a navigation path that
// already exists.
//
// Phase 7c: was five equally-weighted Panel cards stacked in one column —
// the clearest remaining "card soup" the Landing -> Product Visual System
// Audit found. Now a two-region workspace (section nav + contextual pane),
// the same shape System Settings/Linear/Stripe all converged on for
// exactly this problem, applied with Kramflow's own grammar (EventNav's
// icon+label list/Popover pattern, Console-scale typography, dividers
// instead of boxes) rather than copied wholesale from any of them.
const SECTIONS: (SectionNavItem<SettingsSection> & { ownerOnly?: boolean })[] = [
  { id: "details", label: "Event Details" },
  { id: "defaults", label: "Defaults and ownership" },
  { id: "auditoriums", label: "Auditoriums" },
  { id: "collaborators", label: "Collaborators" },
  // Everyone on the event can READ the cue form fields (the owner changes them), so the section is not hidden from non-owners.
  { id: "fields", label: "Form fields" },
  // The event owner manages connections (integrations.manage belongs to the owner preset alone); everyone else reaches an honest explanation from the server's refusal, so the section is not hidden.
  { id: "connections", label: "Connections" },
  { id: "integrations", label: "External API" },
  { id: "control", label: "Device control" },
  { id: "updates", label: "Chat updates" },
  { id: "devices", label: "Signed-in devices" },
  // Personal, for every member: which tools sit on your own navigation bar (never event administration).
  { id: "navigation", label: "Navigation" },
  // A destination, not the destructive action itself: last, label in the danger colour.
  { id: "danger", label: "Danger Zone", tone: "danger", ownerOnly: true },
];

export default function EventSettingsPage() {
  const eventId = useEventId();
  const router = useRouter();
  const connectionStatus = useConnectionStatus();
  const roleOwner = useIsOwner();
  const [handedOver, setHandedOver] = useState<string | null>(null);
  const isOwner = roleOwner && handedOver !== eventId; // after a confirmed transfer owner-only controls go at once; the server's own role is read again by the refresh
  const [section, setSection] = useState<SettingsSection>("details");
  // Unsaved Navigation shortcuts live here, above the section switcher, so moving to another section and back keeps them (per account and event).
  const navWs = useNavWorkspace(eventId);
  // Event Details are held here too (one validated read, the typed draft, the save attempt), so browsing to another section and back keeps them, and
  // leaving Settings by Back, a link, reload or closing the tab asks first while there is typed text or a save with no confirmed outcome.
  const toast = useToast();
  const details = useEventDetails(eventId, (message) => toast.success(message));
  // Account defaults and optional details are held here too (reads, drafts, unresolved saves), keyed by account and event, so browsing sections keeps them. ONE leave guard covers both workspaces.
  const defaults = useDefaultsWorkspace(eventId, (message) => toast.success(message));
  const RANK: Record<Risk, number> = { none: 0, unsaved: 1, sending: 2, unknown: 3 };
  // Auditoriums are held here as well (the typed name, an unresolved create or rename), and join the SAME guard: still one guard and one history owner.
  const rooms = useAuditoriums(eventId, (message) => toast.success(message));
  // Collaborators (an invitation being typed, an unresolved membership change) are held here as well and join the SAME guard.
  const collab = useCollaborators(eventId, (message) => toast.success(message));
  // Form fields (an edited label, an unresolved save or reset) are held here as well and join the SAME guard.
  const fieldsWs = useFormFields(eventId, (message) => toast.success(message));
  const { activate: activateFields } = fieldsWs;
  useEffect(() => { if (section === "fields") activateFields(); }, [section, activateFields]);
  // Connections (a setup being typed, an unresolved save or copy) is held here as well and joins the SAME guard.
  const conns = useConnections(eventId, (message) => toast.success(message));
  const { activate: activateConns } = conns;
  useEffect(() => { if (section === "connections") activateConns(); }, [section, activateConns]);
  // External API (a key name being typed, a rename, an open confirmation, an unresolved request and a one-time key not yet saved) is held here as well and joins the SAME guard. A one-time key never stays mounted behind another section.
  const extApi = useExternalApi(eventId, isOwner, (message) => toast.success(message));
  const { activate: activateExt, hideSecret: hideExtSecret } = extApi;
  useEffect(() => { if (section === "integrations") activateExt(); else hideExtSecret(); }, [section, activateExt, hideExtSecret]);
  // Device control (a chosen command set, an adapter name being typed, an open confirmation, a held one-time pairing code and every unresolved request) is held here as well and joins the SAME guard. A held code never stays mounted behind another section.
  const devCtl = useDeviceControl(eventId, section === "control", (message) => toast.success(message));
  const { activate: activateDev, hideSecret: hideDevSecret } = devCtl;
  useEffect(() => { if (section === "control") activateDev(); else hideDevSecret(); }, [section, activateDev, hideDevSecret]);
  // Chat updates (the chosen example and channel, and the one validated preview read) is held here as well, so browsing sections keeps it for the same event and account. It is read-only: nothing to save, so it never joins the leave guard.
  const chat = useChatUpdates(eventId);
  const { activate: activateChat } = chat;
  useEffect(() => { if (section === "updates") activateChat(); }, [section, activateChat]);
  // Signed-in devices (Settings 10) is an ACCOUNT page: its read and its pending confirmation are held here, scoped to the signed-in account, so browsing sections keeps them and another account never sees them. Nothing to save, so it never joins the leave guard.
  const account = useAccountSessions();
  const { activate: activateAccount } = account;
  useEffect(() => { if (section === "devices") activateAccount(); }, [section, activateAccount]);
  const summary = useEventSummary();
  const eventName = summary.current.status === "ready" && summary.current.value.id === eventId ? summary.current.value.name : null;
  const worst = (x: Risk, y: Risk): Risk => (RANK[x] >= RANK[y] ? x : y);
  const otherRisk: Risk = worst(worst(worst(worst(worst(worst(worst(worst(details.risk, defaults.risk), rooms.risk), collab.risk), fieldsWs.risk), conns.risk), extApi.risk), devCtl.risk), navWs.risk);
  // Delete and transfer (Settings 12) are held here too, so an unresolved one stays visible across sections and joins the SAME guard. They are not sent while other work is unsaved.
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const danger = useEventDanger(`settings:${eventId}`, {
    deleted: () => { toast.success("Event deleted."); setLeaveTo("/dashboard"); },
    transferred: (id, _name, to) => { toast.success(`Ownership transferred to ${to.email}.`); setHandedOver(id); setSection("details"); router.refresh(); },
    // Re-reading the role after a lost access redirects a vanished event away, which would drop an unresolved request's warning: only done when nothing is unresolved.
    lost: (_id, unresolved) => { if (!unresolved) router.refresh(); },
    late: (op, id) => { if (op === "transfer") { setHandedOver(id); router.refresh(); } },
  });
  const risk: Risk = worst(otherRisk, danger.risk);
  // If the event access guard confirms that access is gone, the page is hidden. A delete or transfer that may still complete keeps ONLY its
  // name-free warning, its Stop tracking question and the leave question (reviewed Danger Zone policy): an unresolved one is turned into
  // the held, name-free warning here; named notices are not shown in the access view.
  const accessLost = useEventAccessLost();
  const { accessLost: dangerAccessLost } = danger;
  useEffect(() => { if (accessLost) dangerAccessLost(eventId); }, [accessLost, eventId, dangerAccessLost]);
  const { dialog: leaveDialog } = useLeaveGuard(risk, () => { details.discard(); defaults.discardAll(); rooms.discardAll(); collab.discardAll(); fieldsWs.discardAll(); conns.discardAll(); extApi.discardAll(); devCtl.discardAll(); navWs.discard(); danger.discardAll(); });
  // Leaving a deleted event: first let the leave guard give back the history entry it held, then replace this page, so Back never lands on a trap.
  useEffect(() => {
    if (!leaveTo || risk !== "none") return;
    let done = false;
    const go = () => { if (done) return; done = true; router.replace(leaveTo); };
    if (!(window.history.state as { kfCueEditor?: unknown } | null)?.kfCueEditor) { go(); return; }
    window.addEventListener("popstate", go, { once: true });
    const t = window.setTimeout(go, 1500);
    return () => { window.removeEventListener("popstate", go); window.clearTimeout(t); };
  }, [leaveTo, risk, router]);

  // Owner-only server-side (EventSettingsPanel's own Danger Zone check,
  // unchanged) — hidden from the nav too rather than shown-then-empty, the
  // same courtesy every owner-gated control in this file already follows.
  const visibleSections = SECTIONS.filter((s) => !s.ownerOnly || isOwner);
  const active = visibleSections.find((s) => s.id === section) ?? visibleSections[0];

  return (
    <main className="min-h-screen bg-background flex flex-col">
      <EventShellHeader title="Settings" connectionStatus={connectionStatus} />

      <div className="flex-1 flex flex-col md:flex-row">
        {/* Section navigation: the shared SectionNavigation renders the persistent list from md up and the compact menu below it, from this one
            list. The list is already filtered to what this person may see; everything else about Settings stays here. */}
        <SectionNavigation items={visibleSections} value={active.id} onValueChange={setSection} label="Settings sections" context="Settings" />

        <div className="flex-1 min-w-0 px-fit-4 sm:px-6 xl:px-12 py-8">
          <div className="max-w-2xl">
            <DefaultsNotices ws={defaults} />
            <AuditoriumNotices a={rooms} />
            <CollaboratorNotices c={collab} />
            <FormFieldNotices ws={fieldsWs} />
            <ConnectionNotices c={conns} />
            <ExternalApiNotices x={extApi} />
            <DeviceControlNotices d={devCtl} />
            <KeepOnAccessLoss when={danger.risk !== "none"}>
              <EventDangerNotices x={accessLost ? { ...danger, attempts: [] } : danger} onGone={(op) => (op === "delete" ? router.replace("/dashboard") : router.refresh())} />
            </KeepOnAccessLoss>
            {section === "fields" ? (
              <FormFieldsPanel ws={fieldsWs} rooms={rooms} />
            ) : section === "connections" ? (
              <ConnectionsPanel c={conns} />
            ) : section === "defaults" ? (
              <EventDefaultsPanel ws={defaults} onOpenEventDetails={() => setSection("details")} />
            ) : section === "control" ? (
              <DeviceControlPanel d={devCtl} eventId={eventId} />
            ) : section === "updates" ? (
              <ChatUpdatesPanel d={chat} eventName={eventName} />
            ) : section === "devices" ? (
              <AccountSafetyPanel d={account} workRisk={risk} />
            ) : section === "navigation" ? (
              <NavigationPrefsPanel workspace={navWs} />
            ) : section === "integrations" ? (
              <IntegrationCredentialsPanel x={extApi} eventId={eventId} />
            ) : (
              <EventSettingsPanel
                section={section}
                eventId={eventId}
                details={details}
                rooms={rooms}
                collab={collab}
                danger={danger}
              />
            )}
            {section === "collaborators" && <AccessExplanation c={collab} />}
            {section === "details" && <SupportContextPanel eventId={eventId} connection={connectionStatus} />}
          </div>
        </div>
      </div>
      <EventDangerDialogs x={danger} blockedBy={otherRisk === "none" ? null : otherRisk} onOpenCollaborators={() => setSection("collaborators")} />
      <KeepOnAccessLoss when={risk !== "none"}>{leaveDialog}</KeepOnAccessLoss>
    </main>
  );
}
