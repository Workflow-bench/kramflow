// "The app is leaving for the start page after a CONFIRMED sign-out" (Settings 10 R1 M4). One flag, no dependencies, so the navigation helper and the history owner can share it without importing each other.
// While it is set, nothing may start a navigation of its own (a history step) that would cancel the one to the start page, and no page's leave-warning may trap it.
let leaving = false;
export const isLeaving = () => leaving;
export const markLeaving = () => { leaving = true; };
