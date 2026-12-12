// Why a control is off, and what to do about it (KF-042). A disabled control is never silent: it names the one thing in the way, in a fixed priority, and the next step. Pure.
export interface DisabledInput { busy?: boolean; needsPermission?: string | null; needsLease?: boolean; needsSavedVersion?: boolean; blockers?: number; missing?: string[] }
export interface DisabledAnswer { disabled: boolean; reason: string | null; nextStep: string | null }
export function explainDisabled(i: DisabledInput): DisabledAnswer {
  if (i.busy) return { disabled: true, reason: "Working on the last request.", nextStep: "Wait for it to finish." };
  if (i.needsPermission) return { disabled: true, reason: `You don't have permission to ${i.needsPermission}.`, nextStep: "Ask the event owner to give you that access." };
  if (i.needsLease) return { disabled: true, reason: "Another controller holds the show.", nextStep: "Take control in Run first, or ask them to hand it over." };
  if (i.needsSavedVersion) return { disabled: true, reason: "There are unsaved changes.", nextStep: "Save, then try again." };
  if (i.blockers && i.blockers > 0) return { disabled: true, reason: `${i.blockers} blocker${i.blockers === 1 ? " is" : "s are"} still open.`, nextStep: "Resolve them in Readiness." };
  if (i.missing && i.missing.length > 0) return { disabled: true, reason: `Still needed: ${i.missing.join(", ")}.`, nextStep: `Fill in ${i.missing[0]}.` };
  return { disabled: false, reason: null, nextStep: null };
}
