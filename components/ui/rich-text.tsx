import type { ReactNode } from "react";
import { parseRich, type Token } from "@/lib/rich-text";

// Renders lib/rich-text tokens as elements: never HTML strings. Long words and URLs wrap instead of clipping (KF-067/068).
function node(t: Token, key: number): ReactNode {
  switch (t.t) {
    case "text": return t.v;
    case "bold": return <strong key={key} className="font-semibold">{t.v.map(node)}</strong>;
    case "italic": return <em key={key}>{t.v.map(node)}</em>;
    case "link": return <a key={key} href={t.href} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2 text-accent [overflow-wrap:anywhere]">{t.v}</a>;
  }
}
export function RichText({ text, className }: { text: string; className?: string }) {
  return <p className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${className ?? ""}`}>{parseRich(text).map(node)}</p>;
}
