// KF-004: advisory schedule checks for one viewed session.
//
// Pure and non-mutating: no clock, network, auth or current date. It
// re-derives the same duration cascade as lib/schedule.ts (which is left
// untouched) but on an UNWRAPPED minute cursor, so a computed run that
// crosses midnight is a normal interval here, and it validates every label
// strictly. It reports; it never repairs, reorders or blocks a save.
//
// Policy summary (full rationale: task-004 DESIGN_NOTE.md):
//  - A "stream" is one partition's cues in sort order (the same unit the
//    cascade uses). Streams are never compared with each other. Cues with no
//    partition form their own "no section" stream.
//  - Within a stream, cues are grouped by auditorium. Two known, different
//    auditoriums are never compared. Two cues in the same auditorium, or
//    both with none set, are compared definitively. One set and one unset
//    can only be a "possible" overlap (review, with its own wording).
//  - Fixed labels carry no day. A label is placed on the day of the previous
//    interval's end; if that puts it more than AMBIGUOUS_ORDER_MIN away
//    (either direction) the order is a day-context review, not an overlap
//    or gap, and the edge into that cue is not compared.
//  - Differences under MIN_REPORTED_MIN are rounding of minute-resolution
//    labels and are never reported.
//  - Every cue keeps its existing inclusion: status (including "cut") does
//    not remove a cue, exactly as the cascade treats it today.

export const MIN_REPORTED_MIN = 1;
export const AMBIGUOUS_ORDER_MIN = 12 * 60;
const DAY = 1440;
const STRICT_RE = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i;

export type TimeLabelResult = { kind: "absent" } | { kind: "invalid" } | { kind: "ok"; minutes: number };

/** Strict clock-label parse: hours 1–12, minutes 0–59. Absent (null/blank) is distinct from invalid. */
export function parseTimeLabelStrict(label: string | null | undefined): TimeLabelResult {
  if (label === null || label === undefined) return { kind: "absent" };
  const trimmed = label.trim();
  if (trimmed === "") return { kind: "absent" };
  const m = STRICT_RE.exec(trimmed);
  if (!m) return { kind: "invalid" };
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 1 || h > 12 || min > 59) return { kind: "invalid" };
  const hours24 = (h % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0);
  return { kind: "ok", minutes: hours24 * 60 + min };
}

export function formatClock(unwrappedMinutes: number): string {
  const wrapped = ((Math.round(unwrappedMinutes) % DAY) + DAY) % DAY;
  let h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  const period = h >= 12 ? "PM" : "AM";
  h = h % 12;
  if (h === 0) h = 12;
  return `${h}:${String(m).padStart(2, "0")} ${period}`;
}

export interface CheckCue {
  id: string;
  name: string;
  /** Position in the session's full, unfiltered order. */
  order: number;
  type: "item" | "break";
  partitionId: string | null;
  timeIsComputed: boolean;
  start: string | null;
  end: string | null;
  durationMinutes: number;
  auditoriumId: string | null;
}

export interface CheckPartition {
  id: string;
  label: string;
  startTime: string | null;
}

export type IssueKind =
  | "overlap"
  | "gap"
  | "missing-anchor"
  | "invalid-time"
  | "invalid-duration"
  | "duration-mismatch"
  | "day-context";

/** review = worth a look; info = may well be intentional. */
export type IssueSeverity = "review" | "info";

export interface ScheduleIssue {
  /** Stable across recomputation for the same facts: kind + cue ids + discriminator. */
  id: string;
  kind: IssueKind;
  severity: IssueSeverity;
  /** "possible" only for overlaps where one cue has no auditorium set. */
  certainty: "definite" | "possible";
  /** Affected cue ids, in session order. First is the cue the issue is listed under. */
  cueIds: string[];
  partitionId: string | null;
  /** Minutes of overlap / gap / span, when the kind has one. */
  minutes?: number;
  /** Extra numbers for wording (span vs declared duration, which field, ...). */
  detail?: Record<string, number | string>;
  /** Short human summary; the UI may reword but must not change meaning. */
  message: string;
  /** What the planner can review. */
  hint: string;
}

export interface ScheduleCheckResult {
  issues: ScheduleIssue[];
  issueCount: number;
  affectedCueCount: number;
  reviewCount: number;
  infoCount: number;
  /** Cues whose own interval could not be established, so no overlap/gap involving them is claimed. */
  uncheckedCueIds: string[];
  checkedCueCount: number;
  /** "mismatch": rows and section start times disagree (different revisions); issues are withheld. */
  inputs: "consistent" | "mismatch";
}

interface Interval {
  cue: CheckCue;
  start: number;
  end: number;
  /**
   * Day placement is only comparable between intervals of the same room
   * timeline that share both counters: `lost` (bumped whenever the cursor is
   * lost to invalid or self-contradictory input; global to the section) and
   * `seg` (bumped when that room's own fixed-label order can't be judged
   * without a day). Nothing is compared across either.
   */
  lost: number;
  seg: number;
  /**
   * Order of the cue whose end seeded the cascade cursor this interval hangs
   * off (its own order for a fixed cue, -Infinity for the section start). An
   * unplaced cue after that point could sit anywhere in the cascade's future.
   */
  chainStart: number;
}

const nameOf = (c: CheckCue) => (c.name.trim() ? c.name.trim() : "Untitled cue");
const pl = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function span(a: Interval, b: Interval) {
  return Math.min(a.end, b.end) - Math.max(a.start, b.start);
}

export function analyzeSchedule(input: { cues: CheckCue[]; partitions: CheckPartition[] }): ScheduleCheckResult {
  const partitions = new Map(input.partitions.map((p) => [p.id, p]));
  const cues = [...input.cues].sort((a, b) => a.order - b.order);
  const orderOf = new Map(cues.map((c, i) => [c.id, i]));

  const issues = new Map<string, ScheduleIssue>();
  const unchecked = new Set<string>();
  let inputs: ScheduleCheckResult["inputs"] = "consistent";
  const add = (issue: ScheduleIssue) => {
    if (!issues.has(issue.id)) issues.set(issue.id, issue);
  };
  const ordered = (ids: string[]) => [...ids].sort((a, b) => (orderOf.get(a) ?? 0) - (orderOf.get(b) ?? 0));

  // Streams: one per partition id (null = "no section"), cues already in order.
  const streams = new Map<string | null, CheckCue[]>();
  for (const c of cues) {
    const list = streams.get(c.partitionId) ?? [];
    list.push(c);
    streams.set(c.partitionId, list);
  }

  for (const [partitionId, streamCues] of streams) {
    const partition = partitionId ? partitions.get(partitionId) : undefined;
    // A row naming a partition we were not given means the two inputs come
    // from different revisions (partitions have a foreign key, so it is not a
    // legitimate orphan). Withhold everything rather than guess.
    if (partitionId && !partition) {
      inputs = "mismatch";
      continue;
    }

    // --- anchor for computed cues ---------------------------------------
    let cursor: number | null = null; // unwrapped minutes; null = no usable anchor
    let anchorProblem: "none" | "missing" | "invalid" = "none";
    if (partition) {
      const a = parseTimeLabelStrict(partition.startTime);
      if (a.kind === "ok") cursor = a.minutes;
      else anchorProblem = a.kind === "invalid" ? "invalid" : "missing";
    } else {
      anchorProblem = "missing";
    }
    if (partition && anchorProblem === "invalid") {
      // Reported once against the section's first cue.
      add({
        id: `invalid-time:${streamCues[0].id}:section-start`,
        kind: "invalid-time",
        severity: "review",
        certainty: "definite",
        cueIds: [streamCues[0].id],
        partitionId,
        message: `Section start “${partition.startTime}” isn't a valid time.`,
        hint: "Review the section start time. Cues that depend on it can't be checked.",
        detail: { field: "section start" },
      });
    }

    // cursorUncertain: the cursor was lost to invalid/ambiguous input (not merely never anchored).
    let cursorUncertain = false;
    let pendingNoAnchor: CheckCue[] = [];
    const flushNoAnchor = () => {
      if (pendingNoAnchor.length === 0) return;
      const ids = pendingNoAnchor.map((c) => c.id);
      const reason = !partition
        ? "These computed cues aren't in a section, so there's no section start to count from."
        : anchorProblem === "invalid"
          ? "These computed cues follow an invalid section start."
          : "These computed cues have no usable section start or preceding fixed time.";
      add({
        id: `missing-anchor:${ids.join("+")}`,
        kind: "missing-anchor",
        severity: "review",
        certainty: "definite",
        cueIds: ids,
        partitionId,
        message: reason,
        hint: partition
          ? "Set the section start time, or give an earlier cue a fixed time, so these can be placed."
          : "Move these cues into a section with a start time, or give them fixed times.",
      });
      ids.forEach((id) => unchecked.add(id));
      pendingNoAnchor = [];
    };

    const intervals: Interval[] = [];
    // Unplaced fixed cues (no time at all): their slot is unknown, so they
    // qualify any idle-time claim they could be hiding inside.
    const unplaced: CheckCue[] = [];
    // Day placement of fixed labels is judged per room timeline (see header).
    // Known different auditoriums never constrain each other; an unset room is
    // conservative: it is judged against everything, and everything against it.
    const prevByRoom = new Map<string | null, Interval>();
    let prevAny: Interval | null = null;
    let lost = 0;
    const roomSeg = new Map<string | null, number>();
    let cursorSource = Number.NEGATIVE_INFINITY;
    const loseCursor = () => {
      cursor = null;
      cursorUncertain = true;
      prevByRoom.clear();
      prevAny = null;
      lost++;
    };

    for (const cue of streamCues) {
      const dur = cue.durationMinutes;
      const durOk = typeof dur === "number" && Number.isFinite(dur) && dur >= 0;
      if (!durOk) {
        add({
          id: `invalid-duration:${cue.id}`,
          kind: "invalid-duration",
          severity: "review",
          certainty: "definite",
          cueIds: [cue.id],
          partitionId,
          message: `${nameOf(cue)} has a duration that isn't a valid length of time.`,
          hint: "Review its duration. Timing after it can't be relied on until it's fixed.",
        });
        unchecked.add(cue.id);
        // Its end is unknown, so a computed run after it can't be placed,
        // and its neighbours' day placement is no longer shared.
        loseCursor();
        continue;
      }

      const startR = parseTimeLabelStrict(cue.start);
      const endR = parseTimeLabelStrict(cue.end);

      if (cue.timeIsComputed) {
        // The real cascade only runs inside a section (lib/data/sessions.ts and
        // app/api/programs/route.ts skip unpartitioned groups), so a computed
        // cue with no section is never anchored, whatever literal precedes it.
        if (!partition) {
          pendingNoAnchor.push(cue);
          continue;
        }
        if (cursor === null) {
          if (cursorUncertain) {
            unchecked.add(cue.id); // downstream of invalid/ambiguous input: no made-up conclusions
          } else {
            pendingNoAnchor.push(cue);
          }
          continue;
        }
        flushNoAnchor();
        const start = cursor;
        const end = start + dur;
        // The read rows carry the resolved labels. Judge BOTH boundaries:
        // a supplied label that doesn't parse is invalid data; one that
        // parses but disagrees with the cascade (start or end) means the rows
        // and the section start are from different reads. Absent labels are
        // fine (derivation needs only the anchor and the duration). Fractional
        // durations are skipped: the legacy formatter writes their labels with
        // a fractional minute, which no strict label can match.
        let labelsInvalid = false;
        if (Number.isInteger(dur)) {
          for (const [label, r, field, derived] of [
            [cue.start, startR, "start", start],
            [cue.end, endR, "end", end],
          ] as const) {
            if (r.kind === "invalid") {
              labelsInvalid = true;
              add({
                id: `invalid-time:${cue.id}:${field}`,
                kind: "invalid-time",
                severity: "review",
                certainty: "definite",
                cueIds: [cue.id],
                partitionId,
                message: `${nameOf(cue)} has a calculated ${field} time “${label}” that isn't a valid time.`,
                hint: "The saved times for this cue look unreadable. Reload; if it persists, review the section start and duration.",
                detail: { field },
              });
            } else if (r.kind === "ok" && formatClock(derived) !== formatClock(r.minutes)) {
              inputs = "mismatch";
            }
          }
        }
        if (labelsInvalid) unchecked.add(cue.id); // its supplied times can't back a conclusion
        cursor = end;
        const room = cue.auditoriumId;
        const iv: Interval = { cue, start, end, lost, seg: roomSeg.get(room) ?? 0, chainStart: cursorSource };
        intervals.push(iv);
        prevByRoom.set(room, iv);
        prevAny = iv;
        continue;
      }

      // ---- fixed (literal) cue -----------------------------------------
      let bad = false;
      for (const [label, r, field] of [
        [cue.start, startR, "start"],
        [cue.end, endR, "end"],
      ] as const) {
        if (r.kind === "invalid") {
          bad = true;
          add({
            id: `invalid-time:${cue.id}:${field}`,
            kind: "invalid-time",
            severity: "review",
            certainty: "definite",
            cueIds: [cue.id],
            partitionId,
            message: `${nameOf(cue)} has an ${field} time “${label}” that isn't a valid time.`,
            hint: "Use a time like 9:05 AM. Timing around this cue can't be checked until then.",
            detail: { field },
          });
        }
      }
      if (bad) {
        unchecked.add(cue.id);
        loseCursor();
        continue;
      }
      if (startR.kind === "absent" && endR.kind === "absent") {
        // No fixed time at all: not an interval, and (as in the cascade) the clock is left alone.
        unchecked.add(cue.id);
        unplaced.push(cue);
        continue;
      }

      let startMin: number;
      let endMin: number;
      let ambiguousSelf = false;
      if (startR.kind === "ok" && endR.kind === "ok") {
        const sameDay = endR.minutes - startR.minutes;
        if (sameDay >= 0) {
          startMin = startR.minutes;
          endMin = endR.minutes;
          const diff = Math.abs(sameDay - dur);
          if (diff >= MIN_REPORTED_MIN) {
            add({
              id: `duration-mismatch:${cue.id}`,
              kind: "duration-mismatch",
              severity: "review",
              certainty: "definite",
              cueIds: [cue.id],
              partitionId,
              minutes: sameDay,
              detail: { span: sameDay, duration: dur },
              message: `${nameOf(cue)}: start/end span ${pl(sameDay)} min, but duration is ${pl(dur)} min.`,
              hint: "Review the start, end or duration so they agree.",
            });
          }
        } else {
          const wrapped = sameDay + DAY;
          if (Math.abs(wrapped - dur) < MIN_REPORTED_MIN) {
            startMin = startR.minutes;
            endMin = startR.minutes + wrapped; // plausible overnight cue; duration agrees
          } else {
            ambiguousSelf = true;
            startMin = startR.minutes;
            endMin = startR.minutes;
            add({
              id: `day-context:${cue.id}:self`,
              kind: "day-context",
              severity: "review",
              certainty: "definite",
              cueIds: [cue.id],
              partitionId,
              detail: { duration: dur },
              message: `${nameOf(cue)} ends earlier than it starts and its duration (${pl(dur)} min) doesn't match a trip past midnight.`,
              hint: "The schedule has no day information, so this can't be compared safely. Review the end time or duration.",
            });
          }
        }
      } else if (startR.kind === "ok") {
        startMin = startR.minutes;
        endMin = startMin + dur;
      } else {
        // end only: the cascade resumes from this end; start is derived.
        endMin = (endR as { minutes: number }).minutes;
        startMin = endMin - dur;
        if (startMin < 0) {
          startMin += DAY;
          endMin += DAY;
        }
      }

      if (ambiguousSelf) {
        unchecked.add(cue.id);
        loseCursor();
        continue;
      }

      // Place on the day of the previous interval IN THIS ROOM'S TIMELINE
      // (known rooms are independent; an unset room is judged against all),
      // then judge day context. The cascade cursor below is not room-aware,
      // exactly like the real scheduler.
      const room = cue.auditoriumId;
      const prevInRoom = prevByRoom.get(room) ?? null;
      const prevInNull = prevByRoom.get(null) ?? null;
      const prev: Interval | null =
        room === null
          ? prevAny
          : prevInRoom && prevInNull
            ? prevInRoom.cue.order >= prevInNull.cue.order
              ? prevInRoom
              : prevInNull
            : (prevInRoom ?? prevInNull);
      if (prev) {
        const day = Math.floor(prev.end / DAY) * DAY;
        const length = endMin - startMin;
        const base = ((startMin % DAY) + DAY) % DAY;
        const candidate = day + base;
        const delta = candidate - prev.end;
        if (Math.abs(delta) > AMBIGUOUS_ORDER_MIN) {
          add({
            id: `day-context:${prev.cue.id}+${cue.id}`,
            kind: "day-context",
            severity: "review",
            certainty: "definite",
            cueIds: ordered([prev.cue.id, cue.id]),
            partitionId,
            detail: { previousEnd: formatClock(prev.end), start: formatClock(base) },
            message: `${nameOf(cue)} (${formatClock(base)}) comes ${delta < 0 ? "long before" : "long after"} the end of ${nameOf(prev.cue)} (${formatClock(prev.end)}). This time order may cross midnight.`,
            hint: "Day information is needed to compare these safely. Review the times if they're meant to be the same day.",
          });
          roomSeg.set(room, (roomSeg.get(room) ?? 0) + 1); // its relationship to what came before is withheld
        }
        startMin = candidate;
        endMin = candidate + length;
      }
      cursorSource = cue.order;
      const iv: Interval = { cue, start: startMin, end: endMin, lost, seg: roomSeg.get(room) ?? 0, chainStart: cue.order };
      intervals.push(iv);
      // A usable fixed cue re-anchors the cursor, exactly like the cascade.
      cursor = endMin;
      cursorUncertain = false;
      flushNoAnchor();
      prevByRoom.set(room, iv);
      prevAny = iv;
    }
    flushNoAnchor();

    // --- overlaps and gaps, per auditorium group --------------------------
    const byRoom = new Map<string | null, Interval[]>();
    for (const iv of intervals) {
      const list = byRoom.get(iv.cue.auditoriumId) ?? [];
      list.push(iv);
      byRoom.set(iv.cue.auditoriumId, list);
    }

    const overlapOf = (a: Interval, b: Interval, certainty: "definite" | "possible") => {
      // Same room timeline: same lost-cursor epoch and same day-context segment.
      // Unset-vs-known room (a "possible" overlap) additionally needs both to
      // be on the section's unbroken first timeline, since their day bases
      // were never judged against each other.
      if (a.lost !== b.lost) return;
      if (certainty === "definite" ? a.seg !== b.seg : a.seg !== 0 || b.seg !== 0) return;
      const amount = span(a, b);
      if (amount < MIN_REPORTED_MIN) return;
      const [first, second] = a.cue.order <= b.cue.order ? [a, b] : [b, a];
      const nested = first.start <= second.start && first.end >= second.end;
      const ids = ordered([first.cue.id, second.cue.id]);
      add({
        id: `overlap:${ids.join("+")}`,
        kind: "overlap",
        severity: "review",
        certainty,
        cueIds: ids,
        partitionId,
        minutes: amount,
        detail: { nested: nested ? 1 : 0 },
        message:
          certainty === "possible"
            ? `${nameOf(second.cue)} may overlap ${nameOf(first.cue)} by ${pl(amount)} min. Only one of them has an auditorium set.`
            : nested
              ? `${nameOf(second.cue)} falls inside ${nameOf(first.cue)} (${pl(amount)} min overlap).`
              : `${nameOf(second.cue)} overlaps ${nameOf(first.cue)} by ${pl(amount)} min.`,
        hint:
          certainty === "possible"
            ? "Set the auditorium on both cues, or review their times if they share a room."
            : "Review the fixed start or the preceding duration.",
      });
    };

    for (const [room, group] of byRoom) {
      // Pairwise over the group: O(n²) on one section, bounded by the real cue counts (hundreds).
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) overlapOf(group[i], group[j], "definite");
      }
      // Gaps: against the latest end reached so far, in cue order.
      let reach: Interval | null = null;
      for (const iv of group) {
        if (reach && reach.lost === iv.lost && reach.seg === iv.seg) {
          const gap = iv.start - reach.end;
          // An unplaced cue that could be anywhere downstream of the cursor
          // source feeding `reach`, and that may share this room, could be
          // occupying the space: don't claim it is idle.
          const hidden = unplaced.some(
            (u) => (u.auditoriumId === null || u.auditoriumId === room) && u.order > reach!.chainStart && u.order < iv.cue.order
          );
          if (gap >= MIN_REPORTED_MIN && gap <= AMBIGUOUS_ORDER_MIN && !hidden) {
            const ids = ordered([reach.cue.id, iv.cue.id]);
            add({
              id: `gap:${ids.join("+")}`,
              kind: "gap",
              severity: "info",
              certainty: "definite",
              cueIds: ids,
              partitionId,
              minutes: gap,
              message: `${pl(gap)} min gap before ${nameOf(iv.cue)}.`,
              hint: "Confirm this is intentional.",
            });
          }
        }
        if (!reach || reach.lost !== iv.lost || reach.seg !== iv.seg || iv.end > reach.end) reach = iv;
      }
    }
    // One cue with an auditorium vs one without: only a possible overlap.
    const unset = byRoom.get(null) ?? [];
    for (const [room, group] of byRoom) {
      if (room === null) continue;
      for (const a of unset) for (const b of group) overlapOf(a, b, "possible");
    }
  }

  if (inputs === "mismatch") {
    return { issues: [], issueCount: 0, affectedCueCount: 0, reviewCount: 0, infoCount: 0, uncheckedCueIds: [], checkedCueCount: 0, inputs };
  }

  // Suppress numeric claims that depend on a cue we could not place.
  const list = [...issues.values()].filter((i) => {
    if (i.kind !== "overlap" && i.kind !== "gap") return true;
    return !i.cueIds.some((id) => unchecked.has(id));
  });
  list.sort((a, b) => {
    const ao = orderOf.get(a.cueIds[0]) ?? 0;
    const bo = orderOf.get(b.cueIds[0]) ?? 0;
    return ao - bo || a.id.localeCompare(b.id);
  });
  const affected = new Set<string>();
  list.forEach((i) => i.cueIds.forEach((id) => affected.add(id)));
  const uncheckedIds = ordered([...unchecked]);
  return {
    issues: list,
    issueCount: list.length,
    affectedCueCount: affected.size,
    reviewCount: list.filter((i) => i.severity === "review").length,
    infoCount: list.filter((i) => i.severity === "info").length,
    uncheckedCueIds: uncheckedIds,
    checkedCueCount: cues.length - uncheckedIds.length,
    inputs,
  };
}
