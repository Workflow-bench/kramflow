"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { countdownEms, countdownLines } from "@/lib/countdown-lines";
import { cn } from "@/lib/utils";

/**
 * An operator countdown that never breaks inside a number and never runs past its column. It is drawn at `size` (the type token,
 * so it grows with the reader's text size) whenever the widest line fits the column; only when it cannot fit is it limited to
 * the column's width. The width of a line is measured in the face that is actually showing (the app's font, or a fallback while
 * it loads) so the limit is exact; until it is measured a generous estimate is used, which can only make the figure smaller.
 */
export function CountdownText({ remainingSeconds, isOverrun, size, className }: { remainingSeconds: number; isOverrun: boolean; size: string; className?: string }) {
  const lines = countdownLines(remainingSeconds, isOverrun);
  const key = lines.join("\n");
  const figure = useRef<HTMLParagraphElement>(null);
  const [measured, setMeasured] = useState<{ key: string; ems: number } | null>(null);
  useLayoutEffect(() => {
    const p = figure.current;
    if (!p) return;
    const read = () => {
      const px = parseFloat(getComputedStyle(p).fontSize);
      let widest = 0;
      for (const line of Array.from(p.children)) {
        const range = document.createRange();
        range.selectNodeContents(line);
        widest = Math.max(widest, range.getBoundingClientRect().width);
      }
      // 1% for rounding. Tabular figures scale in proportion to the type size, so this holds at any size.
      if (px > 0 && widest > 0) setMeasured({ key, ems: (widest / px) * 1.01 });
    };
    read();
    const fonts = document.fonts;
    void fonts?.ready.then(read);
    fonts?.addEventListener?.("loadingdone", read);
    return () => fonts?.removeEventListener?.("loadingdone", read);
  }, [key]);
  const ems = measured?.key === key ? measured.ems : countdownEms(lines);
  return (
    <div className="w-full min-w-0 [container-type:inline-size]">
      <p ref={figure} className={cn("whitespace-nowrap tabular-nums", className)} style={{ fontSize: `min(${size}, ${(100 / ems).toFixed(3)}cqi)` }} data-countdown>
        {lines.map((line, i) => (
          <span key={i} className="block">{line}</span>
        ))}
      </p>
    </div>
  );
}
