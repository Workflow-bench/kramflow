// Script blocks on a cue (KF-401..404): typed so spoken words, technical instructions and private operator notes never blur together, in a fixed reading order,
// with a read-time ESTIMATE that is labelled as one and never replaces a typed duration.
import { plainOf } from "@/lib/rich-text";

export type BlockKind = "spoken" | "technical" | "operator_private";
export interface ScriptBlock { id: string; cueId: string; blockKind: BlockKind; text: string; position: number }
export const BLOCK_LABEL: Record<BlockKind, string> = { spoken: "Spoken", technical: "Technical", operator_private: "Operator only" };
const RANK: Record<BlockKind, number> = { spoken: 0, technical: 1, operator_private: 2 };

/** Fixed reading order for a cue: by position, then spoken before technical before private, then by id so the order never flickers. */
export function orderBlocks<T extends Pick<ScriptBlock, "id" | "blockKind" | "position">>(blocks: readonly T[]): T[] {
  return [...blocks].sort((a, b) => a.position - b.position || RANK[a.blockKind] - RANK[b.blockKind] || a.id.localeCompare(b.id));
}
/** Blocks a viewer may read. Operator-private blocks are for managers; the server already filters them, and this keeps a printout honest too. */
export function visibleBlocks<T extends Pick<ScriptBlock, "blockKind">>(blocks: readonly T[], manager: boolean): T[] {
  return blocks.filter((b) => manager || b.blockKind !== "operator_private");
}

export const DEFAULT_WPM = 150;
export const MIN_WPM = 60;
export const MAX_WPM = 260;
export const wordCount = (text: string) => (plainOf(text).trim().match(/\S+/g) ?? []).length;
export interface ReadEstimate { words: number; minutes: number | null; wpm: number; text: string }
/** Spoken words only (technical and private blocks are not read aloud). The assumption is in the sentence, and a typed duration is compared, never overwritten. */
export function readEstimate(blocks: readonly Pick<ScriptBlock, "blockKind" | "text">[], wpm: number = DEFAULT_WPM, plannedMinutes?: number): ReadEstimate {
  const rate = Math.min(MAX_WPM, Math.max(MIN_WPM, Math.round(wpm) || DEFAULT_WPM));
  const words = blocks.filter((b) => b.blockKind === "spoken").reduce((s, b) => s + wordCount(b.text), 0);
  if (words === 0) return { words, minutes: null, wpm: rate, text: "No spoken words to estimate." };
  const minutes = Math.round((words / rate) * 10) / 10;
  const cmp = plannedMinutes && plannedMinutes > 0 ? ` The planned length is ${plannedMinutes} min and stays as typed; ${minutes > plannedMinutes ? `the script may run about ${Math.round((minutes - plannedMinutes) * 10) / 10} min over it` : "the script fits inside it"}.` : "";
  return { words, minutes, wpm: rate, text: `Estimate: about ${minutes} min for ${words} spoken words at ${rate} words a minute. This is an estimate, not a measurement.${cmp}` };
}
