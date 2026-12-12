// How a custom display is formatted for its room (KF-246): font scale, contrast, aspect ratio, mirroring and spacing. Choices are a closed set, so a profile can
// never carry an arbitrary style string, and the CSS they become is built here, once, from those choices only. Nothing about timing or content changes.
export const FONT_SCALES = [1, 1.25, 1.5, 2] as const;
export const CONTRASTS = ["normal", "high"] as const;
export const ASPECTS = ["auto", "16:9", "4:3", "21:9"] as const;
export const SPACINGS = ["normal", "loose"] as const;
export interface DisplayFormat { fontScale: (typeof FONT_SCALES)[number]; contrast: (typeof CONTRASTS)[number]; aspect: (typeof ASPECTS)[number]; mirror: boolean; spacing: (typeof SPACINGS)[number] }
export const DEFAULT_FORMAT: DisplayFormat = { fontScale: 1, contrast: "normal", aspect: "auto", mirror: false, spacing: "normal" };

/** Anything stored or sent becomes a valid format: unknown keys are dropped, out-of-set values fall back to the default for that one field. */
export function normalizeFormat(raw: unknown): DisplayFormat {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    fontScale: (FONT_SCALES as readonly unknown[]).includes(o.fontScale) ? (o.fontScale as DisplayFormat["fontScale"]) : DEFAULT_FORMAT.fontScale,
    contrast: (CONTRASTS as readonly unknown[]).includes(o.contrast) ? (o.contrast as DisplayFormat["contrast"]) : DEFAULT_FORMAT.contrast,
    aspect: (ASPECTS as readonly unknown[]).includes(o.aspect) ? (o.aspect as DisplayFormat["aspect"]) : DEFAULT_FORMAT.aspect,
    mirror: o.mirror === true,
    spacing: (SPACINGS as readonly unknown[]).includes(o.spacing) ? (o.spacing as DisplayFormat["spacing"]) : DEFAULT_FORMAT.spacing,
  };
}
export const isDefaultFormat = (f: DisplayFormat) => JSON.stringify(f) === JSON.stringify(DEFAULT_FORMAT);

export interface FormatStyle { style: Record<string, string | number>; className: string }
/** The style for the display's content wrapper. Text always wraps (overflow-wrap:anywhere) so a large scale never clips a long word; mirroring flips the layout only. */
export function formatStyle(f: DisplayFormat): FormatStyle {
  const style: Record<string, string | number> = { fontSize: `${f.fontScale * 100}%`, overflowWrap: "anywhere" };
  if (f.mirror) style.transform = "scaleX(-1)";
  if (f.aspect !== "auto") { style.aspectRatio = f.aspect.replace(":", " / "); style.maxHeight = "100vh"; style.marginInline = "auto"; style.width = "100%"; }
  if (f.contrast === "high") { style["--color-muted"] = "#e5e5e5"; style["--color-muted-2"] = "#d4d4d4"; }
  return { style, className: f.spacing === "loose" ? "gap-14" : "" };
}
/** Words for the operator's summary line. */
export function describeFormat(f: DisplayFormat): string {
  const parts = [f.fontScale !== 1 ? `text ${Math.round(f.fontScale * 100)}%` : null, f.contrast === "high" ? "high contrast" : null, f.aspect !== "auto" ? `${f.aspect} frame` : null, f.mirror ? "mirrored" : null, f.spacing === "loose" ? "loose spacing" : null].filter(Boolean);
  return parts.length ? parts.join(", ") : "default formatting";
}
