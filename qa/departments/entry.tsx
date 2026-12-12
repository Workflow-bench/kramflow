import "./fixture";
import { createRoot } from "react-dom/client";
import { LensView } from "@/components/lens/lens-view";

const root = createRoot(document.getElementById("root")!);
root.render(<LensView eventId="event-1" initialDept={null} />);
(window as unknown as { __unmount: () => void }).__unmount = () => root.unmount();
