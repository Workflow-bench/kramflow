import { ClipboardCheck, ExternalLink, FileSpreadsheet, FileText, Gauge, Layers, MonitorPlay, Settings as SettingsIcon, Smartphone, UserCheck, Users } from "lucide-react";
import type { DestinationId } from "@/lib/nav/destinations";

type Icon = React.ComponentType<{ className?: string; strokeWidth?: number }>;
// Canonical destination icons (DESIGN.md). One map, so the bar, More, Settings preview and palette cannot drift apart.
export const DESTINATION_ICON: Record<DestinationId, Icon> = {
  plan: FileSpreadsheet,
  run: Gauge,
  displays: MonitorPlay,
  settings: SettingsIcon,
  readiness: ClipboardCheck,
  script: FileText,
  departments: Layers,
  brief: FileText,
  reports: FileText,
  coordinate: Users,
  mycall: UserCheck,
  help: FileText,
  remote: Smartphone,
};
export { ExternalLink };
