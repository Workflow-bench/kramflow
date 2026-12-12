// In-product statements that must stay true (KF-008, KF-354, KF-355). Each boundary names what backs it. Nothing here claims a provider delivery, a backup, a scale or a human
// service that has not been proven or provided; where a limit is unmeasured it says so.
export interface Boundary { topic: string; says: string; backing: string }
export const BOUNDARIES: Boundary[] = [
  { topic: "Offline and weak connections", says: "A browser that loses its connection keeps what is on screen. Notes typed offline can be kept on this device and are sent when the connection returns; they are marked as NOT sent until then. A change whose outcome is not known is shown as unknown and is never resent on its own.", backing: "lib/queue/note-queue.ts; lib/plan/mutation-tracker.ts" },
  { topic: "Live commands are never queued", says: "Go, Hold, Skip, Cut and taking over the controls are never queued or replayed offline. A command that is lost, hung or unreadable stays unknown until a person checks.", backing: "lib/queue/note-queue.ts allow-list; lib/live-command-client.ts" },
  { topic: "Connections to other systems", says: "A read-only feed copies records in from a destination an administrator installed; nothing is written back. Webhooks are accepted only with a valid signature. Control adapters are off: they cannot send a live command. No connection reports 'healthy' or 'delivered' without a real receipt, and none is connected to a real provider today.", backing: "docs/p2/CONNECTOR-DESTINATIONS.md; lib/integrations/control.ts" },
  { topic: "Roles", says: "Owner, editor, viewer, caller, controller, observer, presenter and specialist. Settings > Collaborators shows exactly what each person can do and why.", backing: "lib/domain/effective-access.ts" },
  { topic: "Scale tested", says: "Measured here on fixture data in one browser on one development machine: the plan page at 100, 300 and 1000 cues, a long printed cue sheet, and spreadsheet parsing. This is a record of what happened, not a promise. Simultaneous editors, a real server under load and a real venue network have NOT been tested.", backing: "docs/p2/MEASUREMENTS.md" },
  { topic: "Recovery limits", says: "Deleted cues can be restored from Deleted cues. Live actions cannot be undone. Backup and restore have NOT been drilled, and the database changes some features need are not applied everywhere; those features say 'not enabled' until they are.", backing: "docs/p2/MIGRATION-PATH.md" },
  { topic: "Printed paper", says: "Paper cannot check itself. The freshness code on a printed page needs a connection to answer, and only where it has been set up.", backing: "components/insight/freshness-qr.tsx" },
];

export type OnboardingRole = "caller" | "crew" | "admin";
export const ROLE_INTROS: Record<OnboardingRole, { title: string; lead: string; steps: { text: string; where: string }[] }> = {
  caller: { title: "Calling the show", lead: "You run the show from Run. Everything else is context.", steps: [
    { text: "Read the handover brief: what is on air, what is next, what is not ready.", where: "brief" },
    { text: "Check what the show still needs before you start. A critical need that isn't ready is flagged.", where: "readiness" },
    { text: "On Run, Go and Next are always in the same place. Messages appear at the top so they never cover them.", where: "operator" },
    { text: "If you lose the connection, a command you sent may or may not have arrived. Check before sending it again.", where: "operator" },
  ] },
  crew: { title: "Crew and departments", lead: "You mostly need your own call and what has changed since you last looked.", steps: [
    { text: "Open My call to see your next call and the essentials for your role.", where: "me" },
    { text: "Open Departments to see the plan from your department's side.", where: "lens" },
    { text: "When a version is issued, acknowledge it. That is a record that you have seen it, not an approval.", where: "me" },
    { text: "Write a note on a cue under Coordinate. Offline, it waits on your device and says it has not been sent.", where: "records" },
  ] },
  admin: { title: "Producing and administering", lead: "You set the event up, bring work in, and decide who can do what.", steps: [
    { text: "Bring a plan in from a spreadsheet. Start with a new event, read the preview, and fix the mapping before saving.", where: "operator/cue-sheet" },
    { text: "Set who can do what, and read the explanation of each person's access.", where: "settings" },
    { text: "Rehearse before you rely on an unfamiliar workflow. The Rehearsal view is clearly marked not live.", where: "rehearsal" },
    { text: "Issue a version when the plan is ready, and read the acknowledgement report to see who has seen it.", where: "reports" },
  ] },
};

export const REHEARSAL_STEPS = [
  "Import into a NEW event, never over a live one.",
  "Read the mapping preview and fix any column that was guessed wrong.",
  "Open Readiness and the call sheet and compare them with your old document, line by line, for the first show.",
  "Run a rehearsal. It is marked not live, and nothing in it reaches a display or a person.",
  "Keep the old tool as the source of truth until the team has run one real rehearsal here.",
];
/** Text a person may copy and send themselves. Nothing is sent from here and nobody is contacted. */
export const ASSIST_COPY = "Hello, we are moving a show into KramFlow and would like a short walkthrough of importing our spreadsheet and running a rehearsal before we use it live. Our event is [name], our first show is [date], and our source is [Excel / Google Sheets / other]. Could we book half an hour? We can share a copy of the sheet with names and contact details removed.";
