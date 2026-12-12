// The REAL command palette (components/operator/command-palette.tsx) over the real live store, with the destination registry. Router pushes
// and window.open are recorded so the test can prove where each command would go. Nothing is navigated.
import "./fixture";
import { createRoot } from "react-dom/client";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { ToastProvider } from "@/components/ui/toast";
import { CommandPalette } from "@/components/operator/command-palette";

setSessionUserId("user-aaaa");
(window as unknown as { __opened: string[] }).__opened = [];
window.open = ((url: string) => { (window as unknown as { __opened: string[] }).__opened.push(String(url)); return null; }) as typeof window.open;
createRoot(document.getElementById("root")!).render(<ToastProvider><main style={{ padding: 24 }}>Page</main><CommandPalette /></ToastProvider>);
