// Stand-in for the app router (see entry-back-guard.tsx). Three entries in one document: events, operator, remote.
const at = (name: string) => `${location.pathname}?${name}${location.hash}`;

history.replaceState(null, "", at("events"));
history.pushState(null, "", at("operator"));
history.pushState(null, "", at("remote"));
window.addEventListener("popstate", () => {
  if (location.search !== "?remote") (window as unknown as { __unmount?: () => void }).__unmount?.();
});
export {};
