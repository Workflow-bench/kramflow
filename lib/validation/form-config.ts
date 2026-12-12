import { z } from "zod";
import type { FormFieldConfig } from "@/lib/form-config";
import { validateFields } from "@/lib/domain/form-contract";

// The shape of a definition a client may SEND. Which keys, types, options, references and visibility rules are acceptable is decided by one contract (lib/domain/form-contract.ts), the same one a stored
// definition is held to when it is read, so a made-up field, a duplicate, an invalid reference or an unsupported rule is refused here rather than saved and silently dropped by the cue form.
// `legacySelects` lets a definition saved earlier keep a reference key as a plain choice list unchanged (see the contract).
export function eventFormConfigFor(legacySelects?: ReadonlySet<string>) {
  return z.object({
    eventName: z.string().trim().min(1).max(200),
    fields: z.array(z.unknown()).min(1),
    /** Set by the server on save: increases every time the field definitions change. Clients never choose it. */
    definitionVersion: z.number().int().min(1).optional(),
  }).superRefine((cfg, ctx) => {
    for (const p of validateFields(cfg.fields, { legacySelects })) ctx.addIssue({ code: "custom", path: ["fields", ...(p.key ? [p.key] : [])], message: p.message });
  }).transform((cfg) => ({ ...cfg, fields: (cfg.fields as FormFieldConfig[]).map((f) => ({ ...f, label: f.label.trim() })) }));
}
export const eventFormConfigSchema = eventFormConfigFor();
export type EventFormConfigInput = z.infer<typeof eventFormConfigSchema>;
