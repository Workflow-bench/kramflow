import "./fixture";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { CallSheetPage } from "@/components/readiness/call-sheet-page";

createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <CallSheetPage />
  </ToastProvider>
);
