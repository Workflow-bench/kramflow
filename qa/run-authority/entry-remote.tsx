// Mounted harness for the ACTUAL Remote page (app/e/[eventId]/remote/page.tsx). Same fixture world as the Run
// harness (fixture.ts): real live store, real command client, real authority strip; scripted Supabase client and fetch.
import "./fixture";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/toast";
import RemotePage from "@/app/e/[eventId]/remote/page";

createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <RemotePage />
  </ToastProvider>
);
