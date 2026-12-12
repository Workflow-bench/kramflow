import "./fixture";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { ScriptPage } from "@/components/readiness/script-page";

createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <ScriptPage />
  </ToastProvider>
);
