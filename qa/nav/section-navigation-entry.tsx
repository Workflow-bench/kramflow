// The REAL shared SectionNavigation, mounted in a Settings-shaped page (nav beside a content pane, under a z-40 header stand-in) with
// synthetic items. Selections are recorded on window.__picked so a test can count them.
import "./fixture";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { SectionNavigation, type SectionNavItem } from "@/components/ui/section-navigation";

type W = Window & { __cfg: Record<string, any>; __picked: string[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
const w = window as unknown as W;
const cfg = w.__cfg;
w.__picked = [];

const FULL: SectionNavItem[] = [
  { id: "details", label: "Event Details" },
  { id: "defaults", label: "Defaults and ownership" },
  { id: "auditoriums", label: "Auditoriums" },
  { id: "collaborators", label: "Collaborators" },
  { id: "fields", label: "Form fields" },
  { id: "connections", label: "Connections" },
  { id: "integrations", label: "External API" },
  { id: "control", label: "Device control" },
  { id: "updates", label: "Chat updates" },
  { id: "devices", label: "Signed-in devices" },
  { id: "navigation", label: "Navigation" },
  { id: "danger", label: "Danger Zone", tone: "danger" },
];
const LONG: SectionNavItem[] = [
  { id: "details", label: "Annual leadership and volunteer appreciation gathering schedule and logistics" },
  { id: "defaults", label: "Defaults and ownership" },
];
const variants: Record<string, SectionNavItem[]> = {
  full: FULL,
  restricted: FULL.filter((i) => i.id !== "devices" && i.id !== "navigation" && i.id !== "danger"),
  long: LONG,
    links: [{ id: "a", label: "Overview", href: "#/overview" }, { id: "b", label: "Reports", href: "#/reports" }],
};

function App() {
  const items = variants[cfg.variant ?? "full"];
  const [value, setValue] = useState(items[0].id);
  return (
    <main className="min-h-screen bg-background flex flex-col">
      <header data-shell-header className="relative z-40 h-14 shrink-0 border-b border-line-soft px-4 flex items-center text-primary">Settings</header>
      <div className="flex-1 flex flex-col md:flex-row">
        <SectionNavigation items={items} value={value} onValueChange={(id) => { w.__picked.push(id); setValue(id); }} label="Settings sections" context="Settings" layout={cfg.layout} />
        <div className="flex-1 min-w-0 px-4 sm:px-6 py-8 text-primary">
          <p data-pane>{value}</p>
          <input aria-label="Pane field" className="mt-4 border border-line bg-card px-2 py-1" />
        </div>
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
