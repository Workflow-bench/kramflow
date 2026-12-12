// Spreadsheet column mapping help (KF-331). The model proposes where each column goes, with a confidence; the server drops anything that is not a real column, flags clashes and low
// confidence, and returns a field-level diff of what the first rows would become. Applying a mapping is only ever a person's explicit confirmation (verify.mayApply).
export const MAPPING_SYSTEM = "You propose how the columns of a spreadsheet map onto a cue sheet. Targets: name, startTime, durationMinutes, presenter, department, script, notes, ignore. Use only the column names you are given. Give a confidence from 0 to 1 for each. If unsure, use ignore with low confidence. Never invent a column.";
const CONTACTY = /(\+?\d[\d\s().-]{7,}\d)|([\w.+-]+@[\w-]+\.[\w.-]+)/;
/** What the model is shown: the headers and up to three SHORT sample values per column, with anything shaped like a phone number or email removed. */
export function sampleForModel(headers: readonly string[], rows: readonly Record<string, string>[]): { headers: string[]; samples: Record<string, string[]> } {
  const samples: Record<string, string[]> = {};
  for (const h of headers) samples[h] = rows.slice(0, 3).map((r) => String(r[h] ?? "")).map((v) => (CONTACTY.test(v) ? "[removed]" : v.slice(0, 60)));
  return { headers: [...headers], samples };
}
export const buildMappingPrompt = (s: { headers: string[]; samples: Record<string, string[]> }) => `Columns and sample values:\n${s.headers.map((h) => `- ${h}: ${s.samples[h].join(" | ")}`).join("\n")}`;
