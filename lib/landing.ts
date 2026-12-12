// Where each kind of person starts inside an event (KF-037). Decided from what they can DO, not from a title: the caller starts where the show is run, the producer where it is
// planned, a department lead in their department's view, crew and presenters on their own call, everyone else on the read-only plan. Pure; the page only redirects.
export interface LandingInput { capabilities: ReadonlySet<string>; /** The account is linked to a person with a call or appearance. */ hasOwnCall: boolean; eventHasCues: boolean }
export type Landing = { path: string; why: string };
export function landingFor(i: LandingInput): Landing {
  const can = (c: string) => i.capabilities.has(c);
  if (can("live.control")) return i.eventHasCues ? { path: "/operator", why: "You run the show: Run opens first." } : { path: "/operator/cue-sheet", why: "There are no cues yet, so Plan opens first." };
  if (can("plan.edit")) return { path: "/operator/cue-sheet", why: "You plan the show: Plan opens first." };
  if (can("live.call")) return { path: "/operator", why: "You call the show: Run opens first." };
  if (i.hasOwnCall) return { path: "/me", why: "You have a call: your next call opens first." };
  if (can("readiness.assert_specialist")) return { path: "/lens", why: "You lead a department: your department's view opens first." };
  if (can("plan.read")) return { path: "/script", why: "You can read the plan: it opens as a document." };
  return { path: "/me", why: "Your own call opens first." };
}
