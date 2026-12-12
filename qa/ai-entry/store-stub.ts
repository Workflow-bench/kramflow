import { stateFixture, storeCalls } from "./stubs-data";
// The alert composer's store, with every write recorded instead of performed.
export const useEventStore = () => ({
  state: stateFixture,
  setAlert: async (a: unknown) => { storeCalls.push(`setAlert:${JSON.stringify(a)}`); return true; },
  dismissAlert: () => { storeCalls.push("dismissAlert"); },
});
export const useConnectionStatus = () => "connected";
