// Shared fixture data for the AI entry-point harness. Nothing here is real event data.
const prog = (id: string, order: number, title: string, start: string, end: string, dur: number) => ({
  id, order, type: "item", title, kicker: null, itemCode: null, presenter: "Dr Rao", presenterRequirement: null, presenterContact: "SECRET-PHONE",
  sectionLabel: null, partitionId: null, scheduledStart: start, scheduledEnd: end, timeIsComputed: false, durationMinutes: dur,
  audio: { mic: true, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null },
  cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null,
});
export const sessionsFixture = [
  { id: "s1", sheetName: "s1", eventName: "Fixture event", dayLabel: "Day 1", sessionLabel: "Morning", partitions: [], items: [prog("c1", 1, "Welcome", "9:00 AM", "9:10 AM", 10), prog("c2", 2, "Keynote", "9:10 AM", "9:40 AM", 30)] },
];
const t = (m: number) => new Date(Date.UTC(2026, 9, 26, 9, m)).toISOString();
export const stateFixture = {
  activeSessionId: "s1", progressBySession: { s1: { currentOrder: 3, startedAt: t(0) } }, pausedAt: null, alert: null, notesOverrides: {}, controllerId: null, controllerClaimedAt: null,
  itemActuals: { c1: { actualStart: t(0), actualEnd: t(12) }, c2: { actualStart: t(12), actualEnd: t(46) } },
};
export const storeCalls: string[] = [];
