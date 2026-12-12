import "./fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import { MyCall } from "@/components/readiness/my-call";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <MyCall />
    </ToastProvider>
  </StrictMode>
);
