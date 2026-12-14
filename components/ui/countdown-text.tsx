import { countdownEms, countdownLines } from "@/lib/countdown-lines";
import { cn } from "@/lib/utils";

/**
 * An operator countdown that never breaks inside a number and never runs past its column. It is drawn at `size` (the type token,
 * so it grows with the reader's text size) whenever the widest line fits the column; only when it cannot fit is it limited to
 * the column's width.
 */
export function CountdownText({ remainingSeconds, isOverrun, size, className }: { remainingSeconds: number; isOverrun: boolean; size: string; className?: string }) {
  const lines = countdownLines(remainingSeconds, isOverrun);
  return (
    <div className="w-full min-w-0 [container-type:inline-size]">
      <p className={cn("whitespace-nowrap tabular-nums", className)} style={{ fontSize: `min(${size}, ${(100 / countdownEms(lines)).toFixed(3)}cqi)` }} data-countdown>
        {lines.map((line, i) => (
          <span key={i} className="block">{line}</span>
        ))}
      </p>
    </div>
  );
}
