import "./ai-fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AiAssist } from "@/components/forms/ai-assist";
import { AiReadinessReview } from "@/components/operator/ai-readiness-review";
createRoot(document.getElementById("root")!).render(<StrictMode><div style={{ padding: 12 }}><AiAssist eventId="event-1" /><div style={{ marginTop: 16 }}><AiReadinessReview sessionId="s1" /></div></div></StrictMode>);
