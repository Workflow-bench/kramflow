import { createRoot } from "react-dom/client";
import "./fixture";
import { ToastProvider } from "@/components/ui/toast";
import Page from "@/app/e/[eventId]/operator/cue-sheet/page";

createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <Page />
  </ToastProvider>
);
