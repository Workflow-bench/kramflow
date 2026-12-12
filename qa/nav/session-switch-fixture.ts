// Session switching (PR #71 reconciliation): the Run world of qa/nav/fixture.ts with five shows across two days, one archived and
// one with a very long name. Every /api/live command is HELD until the test answers it (qa/run-authority/fixture.ts). SYNTHETIC.
import "./fixture";
export * from "./fixture";
import { sessions } from "../run-authority/fixture";

const base = sessions[0] as Record<string, unknown>;
const items = base.items as unknown[];
const show = (id: string, dayLabel: string, sessionLabel: string, extra: Record<string, unknown> = {}) => ({ ...base, id, dayLabel, sessionLabel, items, ...extra });
(sessions as unknown[]).push(
  show("session-b", "Day 1", "Evening"),
  show("session-c", "Day 2", "Morning"),
  show("session-d", "Day 2", "Afternoon_" + "VeryLongUnbrokenSessionName".repeat(3)),
  show("session-e", "Day 2", "Evening (old)", { archivedAt: "2026-11-01T00:00:00Z" }),
);
