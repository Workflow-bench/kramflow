import "./formfields-fixture";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { FieldsHost } from "./fields-host";
import { EVENT } from "./formfields-fixture";
createRoot(document.getElementById("root")!).render(<StrictMode><div style={{ padding: 12, maxWidth: 700 }}><FieldsHost eventId={EVENT} /></div></StrictMode>);
export {};
