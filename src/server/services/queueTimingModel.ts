import { QUEUE_STATUSES, type QueueStatus } from '../../shared/queueStatus';
import {
  TIMING_DURATION_KEYS,
  TIMING_QUEUE_TYPES,
  type DurationStats,
  type EstimateConfidence,
  type EstimateMode,
  type QueueEstimateModel,
  type TimingDurationKey,
  type TimingDurations,
  type TimingQueueType,
} from '../../shared/queueTiming';

/**
 * Pure timing model: turns the `timing_events` log into per-match cycles,
 * duration statistics and call-time estimates. No database access here, so
 * the whole model can be tested with hand-written event lists.
 */

/** Assumed called → scored time while an event has no measurements. */
export const DEFAULT_CYCLE_SECONDS = 300;
/** Cycles (per queue type and overall) the statistics look back over. */
export const RECENT_CYCLE_SAMPLES = 20;
/** Below this many samples a median is blended with the default. */
export const MIN_CYCLE_SAMPLES = 3;
const HIGH_CONFIDENCE_SAMPLES = 10;
/** Quartiles need a few samples; below this the range is a fixed factor. */
const MIN_QUARTILE_SAMPLES = 5;
const FALLBACK_LOW_FACTOR = 0.75;
const FALLBACK_HIGH_FACTOR = 1.5;
const MIN_THROUGHPUT_COMPLETIONS = 4;
const THROUGHPUT_COMPLETION_WINDOW = 15;
const MIN_THROUGHPUT_INTERVAL_SECONDS = 15;
/**
 * A match that has been "called" for this many cycle times was most likely
 * forgotten in that state; it must not hold a table in the model forever.
 */
const STALE_CYCLE_FACTOR = 3;
const MIN_STALE_SECONDS = 15 * 60;
/** An overdue active match is still assumed to need this share of a cycle. */
const OVERDUE_REMAINING_FACTOR = 0.2;

const ACTIVE_STATUSES: readonly QueueStatus[] = [
  'called',
  'arrived',
  'on_table',
];

export interface TimingEventRow {
  id: number;
  kind: string;
  queue_type: string | null;
  bracket_game_id: number | null;
  seeding_team_id: number | null;
  seeding_round: number | null;
  double_seeding_match_id: number | null;
  to_status: string | null;
  table_number: number | null;
  occurred_at: Date;
}

export interface SubjectRef {
  queue_type: string | null;
  bracket_game_id: number | null;
  seeding_team_id: number | null;
  seeding_round: number | null;
  double_seeding_match_id: number | null;
}

/**
 * Identity of a match independent of its `game_queue` row, which the queue
 * sync deletes and re-creates.
 */
export function subjectKey(ref: SubjectRef): string | null {
  if (ref.bracket_game_id != null) return `bracket:${ref.bracket_game_id}`;
  if (ref.double_seeding_match_id != null) {
    return `double_seeding:${ref.double_seeding_match_id}`;
  }
  if (ref.seeding_team_id != null && ref.seeding_round != null) {
    return `seeding:${ref.seeding_team_id}:${ref.seeding_round}`;
  }
  return null;
}

/** One pass of a match through the queue, ending in `scored`. Epoch ms. */
export interface QueueCycle {
  subject: string;
  queueType: TimingQueueType;
  table: number | null;
  queuedAt: number | null;
  calledAt: number | null;
  arrivedAt: number | null;
  onTableAt: number | null;
  scoredAt: number;
  scoresheetOpenedAt: number | null;
}

/** Time a match spent called/arrived/on a table; `end` is null while open. */
export interface ActiveInterval {
  subject: string;
  table: number | null;
  start: number;
  end: number | null;
}

export interface CycleAnalysis {
  cycles: QueueCycle[];
  intervals: ActiveInterval[];
  /** Epoch ms of the latest call, arrival, table start or score. */
  lastActivityAt: number | null;
}

interface SubjectState {
  stamps: Partial<Record<QueueStatus, number>>;
  table: number | null;
  scoresheetOpenedAt: number | null;
  interval: ActiveInterval | null;
  lastCycle: QueueCycle | null;
}

function isTimingQueueType(value: string | null): value is TimingQueueType {
  return (TIMING_QUEUE_TYPES as readonly string[]).includes(value ?? '');
}

function isQueueStatus(value: string | null): value is QueueStatus {
  return (QUEUE_STATUSES as readonly string[]).includes(value ?? '');
}

/**
 * Replay the event log (oldest first) into completed cycles and active
 * intervals. Going back a status discards the later timestamps, so a
 * duration always measures the final, uninterrupted run through the states.
 */
export function analyzeTimingEvents(
  events: readonly TimingEventRow[],
): CycleAnalysis {
  const states = new Map<string, SubjectState>();
  const cycles: QueueCycle[] = [];
  const voided = new Set<QueueCycle>();
  const intervals: ActiveInterval[] = [];
  let lastActivityAt: number | null = null;

  const closeInterval = (state: SubjectState, at: number) => {
    if (state.interval) {
      state.interval.end = at;
      state.interval = null;
    }
  };

  for (const event of events) {
    const subject = subjectKey(event);
    if (!subject || !isTimingQueueType(event.queue_type)) continue;
    const at = event.occurred_at.getTime();

    let state = states.get(subject);
    if (!state) {
      state = {
        stamps: {},
        table: null,
        scoresheetOpenedAt: null,
        interval: null,
        lastCycle: null,
      };
      states.set(subject, state);
    }

    if (event.kind === 'scoresheet_opened') {
      state.scoresheetOpenedAt ??= at;
      continue;
    }
    if (event.kind === 'queue_removed') {
      closeInterval(state, at);
      state.stamps = {};
      state.table = null;
      state.scoresheetOpenedAt = null;
      continue;
    }
    if (event.kind === 'queue_table' || event.kind === 'queue_recalled') {
      // Both carry the row's new table_number, so null means the table
      // assignment was removed, not "unknown".
      state.table = event.table_number;
      if (state.interval) state.interval.table = event.table_number;
      // A recall re-stamps called_at on a match already called: it is a
      // fresh call, for durations, activity and staleness alike.
      if (event.kind === 'queue_recalled') {
        lastActivityAt = Math.max(lastActivityAt ?? at, at);
        if (state.stamps.called != null) state.stamps.called = at;
        if (state.interval) state.interval.start = at;
      }
      continue;
    }
    if (event.kind !== 'queue_added' && event.kind !== 'queue_status') continue;
    if (!isQueueStatus(event.to_status)) continue;

    const status = event.to_status;
    if (status === 'queued') {
      closeInterval(state, at);
      state.stamps = { queued: at };
      state.table = null;
      state.scoresheetOpenedAt = null;
      continue;
    }

    // A corrected status after `scored` means the match was not finished:
    // the cycle recorded for it would count the same match twice.
    if (state.stamps.scored != null && status !== 'scored' && state.lastCycle) {
      voided.add(state.lastCycle);
      state.lastCycle = null;
    }

    const statusIndex = QUEUE_STATUSES.indexOf(status);
    for (const later of QUEUE_STATUSES.slice(statusIndex + 1)) {
      delete state.stamps[later];
    }
    state.stamps[status] = at;
    lastActivityAt = Math.max(lastActivityAt ?? at, at);
    if (event.table_number != null) state.table = event.table_number;

    if (ACTIVE_STATUSES.includes(status)) {
      if (!state.interval) {
        state.interval = { subject, table: state.table, start: at, end: null };
        intervals.push(state.interval);
      } else if (state.table != null) {
        state.interval.table = state.table;
      }
      continue;
    }

    closeInterval(state, at);
    const opened = state.scoresheetOpenedAt;
    const cycle: QueueCycle = {
      subject,
      queueType: event.queue_type,
      table: state.table,
      queuedAt: state.stamps.queued ?? null,
      calledAt: state.stamps.called ?? null,
      arrivedAt: state.stamps.arrived ?? null,
      onTableAt: state.stamps.on_table ?? null,
      scoredAt: at,
      scoresheetOpenedAt: opened != null && opened <= at ? opened : null,
    };
    cycles.push(cycle);
    state.lastCycle = cycle;
  }

  return {
    cycles: cycles.filter((cycle) => !voided.has(cycle)),
    intervals,
    lastActivityAt,
  };
}

function secondsBetween(from: number | null, to: number | null): number | null {
  if (from == null || to == null || to < from) return null;
  return (to - from) / 1000;
}

/**
 * When the match entered the called → scored pipeline. A match that was
 * moved straight to `arrived` or `on_table` was never "called", but its
 * table time still starts there.
 */
function pipelineStart(cycle: QueueCycle): number | null {
  return cycle.calledAt ?? cycle.arrivedAt ?? cycle.onTableAt;
}

export function cycleDuration(
  cycle: QueueCycle,
  key: TimingDurationKey,
): number | null {
  switch (key) {
    case 'queued_to_called':
      return secondsBetween(cycle.queuedAt, cycle.calledAt);
    case 'called_to_arrived':
      return secondsBetween(cycle.calledAt, cycle.arrivedAt);
    case 'arrived_to_on_table':
      return secondsBetween(cycle.arrivedAt, cycle.onTableAt);
    case 'on_table_to_scored':
      return secondsBetween(cycle.onTableAt, cycle.scoredAt);
    case 'called_to_scored':
      return secondsBetween(pipelineStart(cycle), cycle.scoredAt);
    case 'queued_to_scored':
      return secondsBetween(cycle.queuedAt, cycle.scoredAt);
    case 'scoresheet_open_to_scored':
      return secondsBetween(cycle.scoresheetOpenedAt, cycle.scoredAt);
  }
}

/** Linear-interpolated quantile of an unsorted sample; null when empty. */
export function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

export function summarizeDurations(values: readonly number[]): DurationStats {
  if (values.length === 0) {
    return {
      count: 0,
      median_seconds: null,
      p25_seconds: null,
      p75_seconds: null,
      mean_seconds: null,
      min_seconds: null,
      max_seconds: null,
    };
  }
  const round = (value: number | null) =>
    value == null ? null : Math.round(value);
  return {
    count: values.length,
    median_seconds: round(quantile(values, 0.5)),
    p25_seconds: round(quantile(values, 0.25)),
    p75_seconds: round(quantile(values, 0.75)),
    mean_seconds: round(values.reduce((a, b) => a + b, 0) / values.length),
    min_seconds: round(Math.min(...values)),
    max_seconds: round(Math.max(...values)),
  };
}

function durationsOf(
  cycles: readonly QueueCycle[],
  key: TimingDurationKey,
): number[] {
  return cycles
    .map((cycle) => cycleDuration(cycle, key))
    .filter((value): value is number => value != null);
}

export function summarizeCycles(
  cycles: readonly QueueCycle[],
): TimingDurations {
  return Object.fromEntries(
    TIMING_DURATION_KEYS.map((key) => [
      key,
      summarizeDurations(durationsOf(cycles, key)),
    ]),
  ) as TimingDurations;
}

/** Cycle time in seconds with the range used for earliest/latest. */
export interface CycleEstimate {
  mid: number;
  low: number;
  high: number;
  samples: number;
}

/**
 * Median of the recent samples. With fewer than MIN_CYCLE_SAMPLES the median
 * is pulled toward `fallback`, so one unusually slow first match does not
 * set the pace for the whole queue.
 */
export function estimateCycle(
  samples: readonly number[],
  fallback: number,
): CycleEstimate {
  const recent = samples.slice(-RECENT_CYCLE_SAMPLES);
  const median = quantile(recent, 0.5);
  if (median == null) {
    return {
      mid: fallback,
      low: fallback * FALLBACK_LOW_FACTOR,
      high: fallback * FALLBACK_HIGH_FACTOR,
      samples: 0,
    };
  }
  const weight = Math.min(recent.length, MIN_CYCLE_SAMPLES) / MIN_CYCLE_SAMPLES;
  const mid = median * weight + fallback * (1 - weight);
  if (recent.length < MIN_QUARTILE_SAMPLES) {
    return {
      mid,
      low: mid * FALLBACK_LOW_FACTOR,
      high: mid * FALLBACK_HIGH_FACTOR,
      samples: recent.length,
    };
  }
  return {
    mid,
    low: Math.min(mid, quantile(recent, 0.25)!),
    high: Math.max(mid, quantile(recent, 0.75)!),
    samples: recent.length,
  };
}

function staleAfterMs(cycleSeconds: number): number {
  return Math.max(cycleSeconds * STALE_CYCLE_FACTOR, MIN_STALE_SECONDS) * 1000;
}

/**
 * How many matches the organisers keep in the called → scored pipeline at
 * once: the upper quartile of the concurrency seen at each recent call.
 * Measured at call instants so breaks do not dilute it, and as an upper
 * quartile so the ramp-up at the start of a session does not either.
 */
export function observedParallelism(
  intervals: readonly ActiveInterval[],
  cycleSeconds: number,
): number {
  const staleMs = staleAfterMs(cycleSeconds);
  const effectiveEnd = (interval: ActiveInterval) =>
    Math.min(interval.end ?? Infinity, interval.start + staleMs);
  const recent = intervals.slice(-RECENT_CYCLE_SAMPLES);
  const concurrency = recent.map(
    (call) =>
      intervals.filter(
        (other) =>
          other.start <= call.start && call.start < effectiveEnd(other),
      ).length,
  );
  return Math.max(1, Math.round(quantile(concurrency, 0.75) ?? 1));
}

/**
 * Seconds between completions, ignoring the longest gaps (breaks). Null when
 * too few matches have been scored.
 */
export function throughputIntervalSeconds(
  cycles: readonly QueueCycle[],
): number | null {
  const completions = cycles
    .map((cycle) => cycle.scoredAt)
    .sort((a, b) => a - b)
    .slice(-THROUGHPUT_COMPLETION_WINDOW);
  if (completions.length < MIN_THROUGHPUT_COMPLETIONS) return null;
  const gaps = completions
    .slice(1)
    .map((at, index) => (at - completions[index]) / 1000)
    .sort((a, b) => a - b);
  const kept = gaps.slice(0, Math.max(1, Math.ceil(gaps.length * 0.8)));
  const mean = kept.reduce((a, b) => a + b, 0) / kept.length;
  return Math.max(mean, MIN_THROUGHPUT_INTERVAL_SECONDS);
}

export interface ActiveQueueItem {
  queueType: TimingQueueType;
  /** Epoch ms the match entered the pipeline. */
  startedAt: number;
  /** Teams playing it: none of them can be called elsewhere meanwhile. */
  teamIds?: readonly number[];
}

export interface QueuedQueueItem {
  id: number;
  queueType: TimingQueueType;
  teamIds?: readonly number[];
}

export interface ItemEstimate {
  id: number;
  ahead: number;
  /** Epoch ms. */
  estimatedAt: number;
  earliestAt: number;
  latestAt: number;
}

export interface EstimatePlan {
  model: QueueEstimateModel;
  estimates: ItemEstimate[];
}

type CycleBound = 'mid' | 'low' | 'high';

/**
 * Walk the queue through `parallelism` slots: every active match frees its
 * slot one cycle after it started, and each queued match is called when the
 * earliest slot frees and none of its teams is still playing, holding the
 * slot and its teams for one cycle in turn. `busy` lists the matches whose
 * teams are out, also when they hold no slot in the model.
 */
function simulateCalls(
  queued: readonly QueuedQueueItem[],
  active: readonly ActiveQueueItem[],
  busy: readonly ActiveQueueItem[],
  parallelism: number,
  cycleMs: (type: TimingQueueType) => number,
  now: number,
): number[] {
  const endOf = (item: ActiveQueueItem) => {
    const cycle = cycleMs(item.queueType);
    return Math.max(
      item.startedAt + cycle,
      now + cycle * OVERDUE_REMAINING_FACTOR,
    );
  };
  const teamFreeAt = new Map<number, number>();
  for (const item of busy) {
    const end = endOf(item);
    for (const team of item.teamIds ?? []) {
      teamFreeAt.set(team, Math.max(teamFreeAt.get(team) ?? now, end));
    }
  }

  let slots = active.map(endOf).sort((a, b) => a - b);
  // More matches are out than the pipeline normally holds: the earliest
  // completions only bring it back to normal and free no slot.
  if (slots.length > parallelism) {
    slots = slots.slice(slots.length - parallelism);
  }
  while (slots.length < parallelism) slots.unshift(now);

  return queued.map((item) => {
    const teams = item.teamIds ?? [];
    const teamsReady = Math.max(
      now,
      ...teams.map((team) => teamFreeAt.get(team) ?? now),
    );
    // Waiting for its teams, a match takes the last slot free by then and
    // leaves the earlier ones to the matches behind it.
    let slotIndex = slots.length - 1;
    while (slotIndex > 0 && slots[slotIndex] > teamsReady) slotIndex--;
    const [slotAt] = slots.splice(slotIndex, 1);
    const calledAt = Math.max(slotAt, teamsReady);
    const freeAt = calledAt + cycleMs(item.queueType);
    for (const team of teams) teamFreeAt.set(team, freeAt);
    const insertAt = slots.findIndex((slot) => slot > freeAt);
    slots.splice(insertAt === -1 ? slots.length : insertAt, 0, freeAt);
    return calledAt;
  });
}

export interface EstimateInput {
  analysis: CycleAnalysis;
  queued: readonly QueuedQueueItem[];
  active: readonly ActiveQueueItem[];
  /** Epoch ms. */
  now: number;
}

export function planEstimates({
  analysis,
  queued,
  active,
  now,
}: EstimateInput): EstimatePlan {
  const { cycles, intervals, lastActivityAt } = analysis;
  const measured = cycles
    .filter((cycle) => cycleDuration(cycle, 'called_to_scored') != null)
    .sort((a, b) => a.scoredAt - b.scoredAt);
  const overall = estimateCycle(
    durationsOf(measured, 'called_to_scored'),
    DEFAULT_CYCLE_SECONDS,
  );
  const throughput =
    overall.samples < MIN_CYCLE_SAMPLES
      ? throughputIntervalSeconds(cycles)
      : null;

  let mode: EstimateMode;
  let byType: Record<TimingQueueType, CycleEstimate>;
  let parallelism: number;
  let occupying: readonly ActiveQueueItem[];

  const recentIntervals = intervals.slice(-RECENT_CYCLE_SAMPLES);
  const tablesObserved = new Set(
    recentIntervals
      .map((interval) => interval.table)
      .filter((table) => table != null),
  ).size;
  const staleMs = staleAfterMs(overall.mid);
  const liveActive = active.filter((item) => now - item.startedAt <= staleMs);

  if (overall.samples >= MIN_CYCLE_SAMPLES) {
    mode = 'measured';
    byType = Object.fromEntries(
      TIMING_QUEUE_TYPES.map((type) => {
        const samples = durationsOf(
          measured.filter((cycle) => cycle.queueType === type),
          'called_to_scored',
        );
        return [
          type,
          samples.length >= MIN_CYCLE_SAMPLES
            ? estimateCycle(samples, overall.mid)
            : overall,
        ];
      }),
    ) as Record<TimingQueueType, CycleEstimate>;
    parallelism = observedParallelism(intervals, overall.mid);
    occupying = liveActive;
  } else if (throughput != null) {
    // Nothing is known about tables here, only the pace of completions, so
    // the queue is modelled as a single slot turning over at that pace.
    mode = 'throughput';
    const pace: CycleEstimate = {
      mid: throughput,
      low: throughput * FALLBACK_LOW_FACTOR,
      high: throughput * FALLBACK_HIGH_FACTOR,
      samples: 0,
    };
    byType = { seeding: pace, bracket: pace, double_seeding: pace };
    parallelism = 1;
    occupying = [];
  } else {
    mode = 'default';
    byType = { seeding: overall, bracket: overall, double_seeding: overall };
    parallelism = Math.max(1, liveActive.length, tablesObserved);
    occupying = liveActive;
  }

  const run = (bound: CycleBound) =>
    simulateCalls(
      queued,
      occupying,
      // A match past the stale threshold stops holding a table in the model,
      // but its teams are still out until it is scored.
      active,
      parallelism,
      (type) => byType[type][bound] * 1000,
      now,
    );
  const mid = run('mid');
  const low = run('low');
  const high = run('high');

  let confidence: EstimateConfidence = 'low';
  if (mode === 'measured') {
    confidence = overall.samples >= HIGH_CONFIDENCE_SAMPLES ? 'high' : 'medium';
  }

  return {
    model: {
      mode,
      confidence,
      parallelism,
      tables_observed: tablesObserved,
      active_count: active.length,
      queued_count: queued.length,
      cycle_seconds: Math.round(
        mode === 'throughput' ? byType.seeding.mid : overall.mid,
      ),
      cycle_seconds_by_type: {
        seeding: Math.round(byType.seeding.mid),
        bracket: Math.round(byType.bracket.mid),
        double_seeding: Math.round(byType.double_seeding.mid),
      },
      sample_count: overall.samples,
      last_activity_at:
        lastActivityAt == null ? null : new Date(lastActivityAt).toISOString(),
    },
    // In expected call order: a match whose teams are busy can be passed by
    // the ones behind it, so queue order is not call order.
    estimates: queued
      .map((item, index) => ({ item, index }))
      .sort((a, b) => mid[a.index] - mid[b.index] || a.index - b.index)
      .map(({ item, index }, ahead) => ({
        id: item.id,
        ahead,
        estimatedAt: mid[index],
        earliestAt: Math.min(low[index], mid[index]),
        latestAt: Math.max(high[index], mid[index]),
      })),
  };
}
