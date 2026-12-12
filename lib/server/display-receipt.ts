import "server-only";
import type { Program } from "@/lib/types";
import { OPERATOR_PRIVATE, SCREEN_FIELDS, type OutputScreen } from "@/lib/server/display-projection";
import { contactDelivery } from "@/lib/server/data-scope";

// What a display actually receives (KF-245), derived from the SAME tables the delivery path uses (SCREEN_FIELDS, OPERATOR_PRIVATE, contactDelivery), so the
// preview cannot say something the screen does not get. The sample row masks the contact value: the preview names the field, it does not reveal it.
const FIELD_LABEL: Partial<Record<keyof Program, string>> = {
  id: "Cue identity", order: "Order", type: "Kind", title: "Title", kicker: "Kicker", itemCode: "Item code", presenter: "Presenter name", sectionLabel: "Section name", partitionId: "Section", scheduledStart: "Start", scheduledEnd: "End",
  timeIsComputed: "Start is calculated", durationMinutes: "Length", status: "Status", colorTag: "Colour tag", auditoriumId: "Room", stageNotes: "Stage notes", presenterRequirement: "What the presenter needs", props: "Props", curtains: "Curtains", audio: "Audio", video: "Video",
  lights: "Lights", cameraAngle: "Camera angle", presenterContact: "Presenter contact", notes: "Operator notes", team: "Team",
};
const ALL: (keyof Program)[] = Object.keys(FIELD_LABEL) as (keyof Program)[];

export interface Receipt { screen: OutputScreen; audience: "public" | "backstage"; delivered: string[]; withheld: { field: string; why: string }[]; contactIncluded: boolean }
export function receiptFor(screen: OutputScreen, audience: "public" | "backstage"): Receipt {
  const allowed = new Set<keyof Program>(SCREEN_FIELDS[screen]);
  const contactIncluded = contactDelivery({ kind: "display-link", linkAudience: audience, displayType: screen }) === "include";
  const delivered: string[] = [];
  const withheld: Receipt["withheld"] = [];
  for (const f of ALL) {
    const label = FIELD_LABEL[f] ?? String(f);
    if (OPERATOR_PRIVATE.includes(f)) withheld.push({ field: label, why: "Operator-private: never sent to a screen." });
    else if (f === "presenterContact") {
      if (contactIncluded && allowed.has(f)) delivered.push(label);
      else withheld.push({ field: label, why: audience === "public" ? "Public links never receive contacts." : "Only the green-room screen of a backstage link receives contacts." });
    }
    else if (allowed.has(f)) delivered.push(label);
    else withheld.push({ field: label, why: `Not part of the ${screen.replace("-", " ")} screen.` });
  }
  return { screen, audience, delivered, withheld, contactIncluded };
}
