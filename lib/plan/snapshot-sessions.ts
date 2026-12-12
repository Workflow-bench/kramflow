import type { Program, Session } from "@/lib/types";
import type { PlanSnapshot } from "@/lib/plan/snapshot";

// An issued version is an immutable snapshot; this turns it back into the Session[] shape the exporters and printers read, so a document can be
// produced FROM A CHOSEN ISSUE rather than from whatever the draft says now. Presenter contacts are never in a snapshot, so none appear here.
export function sessionsFromSnapshot(snap: PlanSnapshot): Session[] {
  return snap.sessions.map((s) => ({
    id: s.id,
    sheetName: `${s.dayLabel} ${s.sessionLabel}`.trim(),
    eventName: "",
    dayLabel: s.dayLabel,
    sessionLabel: s.sessionLabel,
    partitions: s.sections.map((p) => ({ id: p.id, sessionId: s.id, label: p.label, sortOrder: p.sortOrder, startTime: p.startTime })),
    items: s.cues.map<Program>((c) => ({
      id: c.id,
      order: c.order,
      type: c.type,
      title: c.name,
      kicker: null,
      itemCode: null,
      presenter: c.presenter,
      presenterRequirement: c.presenterRequirement,
      presenterContact: null,
      sectionLabel: null,
      partitionId: c.sectionId,
      scheduledStart: c.start,
      scheduledEnd: c.end,
      timeIsComputed: c.timeIsComputed,
      durationMinutes: c.durationMinutes,
      audio: { mic: c.mic, track: c.track },
      video: { sidescreen: c.sidescreen as Program["video"]["sidescreen"], backdrop: c.backdrop, pptSide: c.pptSide },
      lights: { hall: c.hallLights, stage: c.stageLights },
      cameraAngle: c.cameraAngle,
      props: c.props,
      curtains: (c.curtains as Program["curtains"]) ?? null,
      stageNotes: c.description,
      team: null,
      notes: c.notes,
      status: c.status as Program["status"],
      colorTag: c.colorTag,
      auditoriumId: c.auditoriumId,
    })),
  }));
}
