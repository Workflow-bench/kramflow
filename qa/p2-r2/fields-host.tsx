// Test host for the Form fields panel: the same wiring the Settings page does (one lifecycle held above the panel, activated when the section opens, notices rendered beside it), without the rest of the page.
import { useEffect } from "react";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { FormFieldsPanel, FormFieldNotices } from "@/components/forms/form-fields-panel";
import { useFormFields } from "@/components/forms/use-form-fields";
import type { AuditoriumsApi } from "@/components/forms/use-auditoriums";

setSessionUserId("user-aaaa");
const NO_ROOMS = { rooms: [] } as unknown as AuditoriumsApi;
export function FieldsHost({ eventId }: { eventId: string }) {
  const ws = useFormFields(eventId, () => {});
  const { activate } = ws;
  useEffect(() => { activate(); }, [activate]);
  return <><FormFieldNotices ws={ws} /><FormFieldsPanel ws={ws} rooms={NO_ROOMS} /></>;
}
