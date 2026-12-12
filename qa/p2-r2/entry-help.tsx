import "./help-fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HelpView } from "@/components/onboarding/help-view";
createRoot(document.getElementById("root")!).render(<StrictMode><HelpView eventId="event-1" /></StrictMode>);
