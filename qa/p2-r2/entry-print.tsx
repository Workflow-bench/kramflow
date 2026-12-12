import "./print-fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Page from "@/app/e/[eventId]/operator/cue-sheet/print/page";
createRoot(document.getElementById("root")!).render(<StrictMode><Page /></StrictMode>);
