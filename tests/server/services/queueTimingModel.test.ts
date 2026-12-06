import { describe, it, expect } from 'vitest';
import {
  DEFAULT_CYCLE_SECONDS,
  analyzeTimingEvents,
  cycleDuration,
  estimateCycle,
  observedParallelism,
  planEstimates,
  quantile,
  summarizeDurations,
  throughputIntervalSeconds,
  type QueuedQueueItem,
  type TimingEventRow,
} from '../../../src/server/services/queueTimingModel';

const T0 = Date.UTC(2026, 4, 9, 8, 0, 0);
const MIN = 60_000;

let nextId = 1;

function ev(
  team: number,
  kind: string,
  toStatus: string | null,
  minutes: number,
  extra: Partial<TimingEventRow> = {},
): TimingEventRow {
  return {
    id: nextId++,
    kind,
    queue_type: 'seeding',
    bracket_game_id: null,
    seeding_team_id: team,
    seeding_round: 1,
    double_seeding_match_id: null,
    to_status: toStatus,
    table_number: null,
    occurred_at: new Date(T0 + minutes * MIN),
    ...extra,
  };
}

/** A seeding run that is called at `calledMin` and scored `cycleMin` later. */
function run(
  team: number,
  calledMin: number,
  cycleMin: number,
  table: number | null = null,
): TimingEventRow[] {
  return [
    ev(team, 'queue_added', 'queued', 0),
    ev(team, 'queue_status', 'called', calledMin, { table_number: table }),
    ev(team, 'queue_status', 'scored', calledMin + cycleMin, {
      table_number: table,
    }),
  ];
}

function sorted(events: TimingEventRow[]): TimingEventRow[] {
  return [...events].sort(
    (a, b) => a.occurred_at.getTime() - b.occurred_at.getTime() || a.id - b.id,
  );
}

function queuedItems(count: number): QueuedQueueItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: 100 + index,
    queueType: 'seeding' as const,
  }));
}

describe('quantile / summarizeDurations', () => {
  it('interpolates between samples', () => {
    expect(quantile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(quantile([40, 10, 30, 20], 0.25)).toBe(17.5);
    expect(quantile([], 0.5)).toBeNull();
  });

  it('reports nulls for an empty sample', () => {
    expect(summarizeDurations([])).toEqual({
      count: 0,
      median_seconds: null,
      p25_seconds: null,
      p75_seconds: null,
      mean_seconds: null,
      min_seconds: null,
      max_seconds: null,
    });
  });

  it('is not moved by a single outlier', () => {
    const stats = summarizeDurations([300, 310, 290, 305, 3000]);
    expect(stats.median_seconds).toBe(305);
    expect(stats.mean_seconds).toBe(841);
    expect(stats.max_seconds).toBe(3000);
  });
});

describe('analyzeTimingEvents', () => {
  it('derives every stage duration of a full cycle', () => {
    const { cycles, intervals } = analyzeTimingEvents([
      ev(1, 'queue_added', 'queued', 0),
      ev(1, 'queue_status', 'called', 10, { table_number: 3 }),
      ev(1, 'queue_status', 'arrived', 12, { table_number: 3 }),
      ev(1, 'scoresheet_opened', 'on_table', 13),
      ev(1, 'queue_status', 'on_table', 13, { table_number: 3 }),
      ev(1, 'queue_status', 'scored', 17, { table_number: 3 }),
    ]);

    expect(cycles).toHaveLength(1);
    const [cycle] = cycles;
    expect(cycle.table).toBe(3);
    expect(cycleDuration(cycle, 'queued_to_called')).toBe(600);
    expect(cycleDuration(cycle, 'called_to_arrived')).toBe(120);
    expect(cycleDuration(cycle, 'arrived_to_on_table')).toBe(60);
    expect(cycleDuration(cycle, 'on_table_to_scored')).toBe(240);
    expect(cycleDuration(cycle, 'called_to_scored')).toBe(420);
    expect(cycleDuration(cycle, 'queued_to_scored')).toBe(1020);
    expect(cycleDuration(cycle, 'scoresheet_open_to_scored')).toBe(240);
    expect(intervals).toEqual([
      {
        subject: 'seeding:1:1',
        table: 3,
        start: T0 + 10 * MIN,
        end: T0 + 17 * MIN,
      },
    ]);
  });

  it('measures from the last call when a match goes back to queued', () => {
    const { cycles, intervals } = analyzeTimingEvents([
      ev(1, 'queue_added', 'queued', 0),
      ev(1, 'queue_status', 'called', 5),
      ev(1, 'queue_status', 'queued', 8),
      ev(1, 'queue_status', 'called', 20),
      ev(1, 'queue_status', 'scored', 26),
    ]);

    expect(cycles).toHaveLength(1);
    expect(cycleDuration(cycles[0], 'called_to_scored')).toBe(360);
    expect(cycleDuration(cycles[0], 'queued_to_called')).toBe(720);
    expect(intervals.map((i) => [i.start, i.end])).toEqual([
      [T0 + 5 * MIN, T0 + 8 * MIN],
      [T0 + 20 * MIN, T0 + 26 * MIN],
    ]);
  });

  it('drops later stamps when a status is stepped back', () => {
    const { cycles } = analyzeTimingEvents([
      ev(1, 'queue_added', 'queued', 0),
      ev(1, 'queue_status', 'called', 1),
      ev(1, 'queue_status', 'arrived', 2),
      ev(1, 'queue_status', 'on_table', 3),
      ev(1, 'queue_status', 'arrived', 4),
      ev(1, 'queue_status', 'scored', 9),
    ]);

    expect(cycles[0].onTableAt).toBeNull();
    expect(cycleDuration(cycles[0], 'on_table_to_scored')).toBeNull();
    expect(cycleDuration(cycles[0], 'called_to_scored')).toBe(480);
  });

  it('counts a match once when "scored" is corrected and set again', () => {
    const { cycles } = analyzeTimingEvents([
      ev(1, 'queue_added', 'queued', 0),
      ev(1, 'queue_status', 'called', 1),
      ev(1, 'queue_status', 'scored', 3),
      ev(1, 'queue_status', 'on_table', 4),
      ev(1, 'queue_status', 'scored', 7),
    ]);

    expect(cycles).toHaveLength(1);
    expect(cycles[0].scoredAt).toBe(T0 + 7 * MIN);
  });

  it('keeps a played cycle when the score is rejected and re-queued', () => {
    const { cycles } = analyzeTimingEvents([
      ev(1, 'queue_added', 'queued', 0),
      ev(1, 'queue_status', 'called', 1),
      ev(1, 'queue_status', 'scored', 6),
      ev(1, 'queue_status', 'queued', 10),
      ev(1, 'queue_status', 'called', 20),
      ev(1, 'queue_status', 'scored', 24),
    ]);

    expect(cycles.map((c) => cycleDuration(c, 'called_to_scored'))).toEqual([
      300, 240,
    ]);
  });

  it('follows a match across a deleted and re-created queue row', () => {
    const { cycles, intervals } = analyzeTimingEvents([
      ev(1, 'queue_added', 'queued', 0),
      ev(1, 'queue_status', 'called', 2),
      ev(1, 'queue_removed', null, 3),
      ev(1, 'queue_added', 'queued', 3),
      ev(1, 'queue_status', 'called', 10),
      ev(1, 'queue_status', 'scored', 15),
    ]);

    expect(cycles).toHaveLength(1);
    expect(cycleDuration(cycles[0], 'called_to_scored')).toBe(300);
    expect(intervals[0].end).toBe(T0 + 3 * MIN);
  });

  it('yields no durations for a match scored without being queued', () => {
    const { cycles, intervals } = analyzeTimingEvents([
      ev(1, 'queue_added', 'scored', 5),
    ]);

    expect(cycles).toHaveLength(1);
    expect(cycleDuration(cycles[0], 'called_to_scored')).toBeNull();
    expect(intervals).toEqual([]);
  });

  it('treats a recall as a fresh call', () => {
    const analysis = analyzeTimingEvents([
      ev(1, 'queue_added', 'queued', 0),
      ev(1, 'queue_status', 'called', 1),
      ev(1, 'queue_recalled', null, 40),
    ]);

    expect(analysis.lastActivityAt).toBe(T0 + 40 * MIN);
    expect(analysis.intervals).toHaveLength(1);
    expect(analysis.intervals[0]).toMatchObject({
      start: T0 + 40 * MIN,
      end: null,
    });
  });

  it('clears the table when an assignment is removed', () => {
    const analysis = analyzeTimingEvents([
      ev(1, 'queue_added', 'queued', 0),
      ev(1, 'queue_status', 'called', 1, { table_number: 2 }),
      ev(1, 'queue_table', null, 2, { table_number: null }),
      ev(1, 'queue_status', 'scored', 6),
    ]);

    expect(analysis.cycles).toHaveLength(1);
    expect(analysis.cycles[0].table).toBeNull();
  });

  it('ignores events that identify no match', () => {
    const { cycles } = analyzeTimingEvents([
      ev(1, 'queue_status', 'scored', 5, { seeding_team_id: null }),
      ev(1, 'queue_status', 'scored', 5, { queue_type: null }),
    ]);
    expect(cycles).toEqual([]);
  });
});

describe('estimateCycle', () => {
  it('falls back to the default without samples', () => {
    expect(estimateCycle([], DEFAULT_CYCLE_SECONDS)).toEqual({
      mid: 300,
      low: 225,
      high: 450,
      samples: 0,
    });
  });

  it('blends a single sample with the fallback', () => {
    const estimate = estimateCycle([900], 300);
    expect(estimate.mid).toBe(500);
    expect(estimate.samples).toBe(1);
  });

  it('uses the median and quartiles once there is enough data', () => {
    const estimate = estimateCycle([200, 240, 260, 300, 2000], 300);
    expect(estimate).toEqual({ mid: 260, low: 240, high: 300, samples: 5 });
  });

  it('only looks at the most recent samples', () => {
    const old = Array.from({ length: 30 }, () => 1000);
    const recent = Array.from({ length: 20 }, () => 200);
    expect(estimateCycle([...old, ...recent], 300).mid).toBe(200);
  });
});

describe('observedParallelism', () => {
  it('finds the number of matches kept out at once', () => {
    // Two tables: each new match is called as the one before it on the
    // same table is scored.
    const events = sorted(
      [0, 1, 2, 3, 4, 5].flatMap((slot) =>
        run(slot + 1, 10 + Math.floor(slot / 2) * 5 + (slot % 2), 5),
      ),
    );
    const { intervals } = analyzeTimingEvents(events);
    expect(observedParallelism(intervals, 300)).toBe(2);
  });

  it('is 1 for strictly sequential calls', () => {
    const events = sorted([1, 2, 3, 4].flatMap((n) => run(n, n * 10, 5)));
    expect(
      observedParallelism(analyzeTimingEvents(events).intervals, 300),
    ).toBe(1);
  });

  it('does not count a match forgotten in "called" forever', () => {
    const events = sorted([
      ev(99, 'queue_added', 'queued', 0),
      ev(99, 'queue_status', 'called', 1),
      ...[1, 2, 3, 4].flatMap((n) => run(n, 100 + n * 10, 5)),
    ]);
    expect(
      observedParallelism(analyzeTimingEvents(events).intervals, 300),
    ).toBe(1);
  });
});

describe('throughputIntervalSeconds', () => {
  const scoredAt = (minutes: number[]) =>
    analyzeTimingEvents(
      minutes.map((minute, index) =>
        ev(index + 1, 'queue_added', 'scored', minute),
      ),
    ).cycles;

  it('needs a few completions', () => {
    expect(throughputIntervalSeconds(scoredAt([0, 4, 8]))).toBeNull();
  });

  it('ignores a break between completions', () => {
    expect(throughputIntervalSeconds(scoredAt([0, 4, 8, 12, 72, 76, 80]))).toBe(
      240,
    );
  });
});

describe('planEstimates', () => {
  it('assumes the default cycle on one table when nothing is known', () => {
    const now = T0;
    const plan = planEstimates({
      analysis: analyzeTimingEvents([]),
      queued: queuedItems(3),
      active: [],
      now,
    });

    expect(plan.model).toMatchObject({
      mode: 'default',
      confidence: 'low',
      parallelism: 1,
      cycle_seconds: 300,
      sample_count: 0,
      queued_count: 3,
    });
    expect(plan.estimates.map((e) => (e.estimatedAt - now) / MIN)).toEqual([
      0, 5, 10,
    ]);
    expect(plan.estimates.map((e) => e.ahead)).toEqual([0, 1, 2]);
    expect((plan.estimates[2].earliestAt - now) / MIN).toBe(7.5);
    expect((plan.estimates[2].latestAt - now) / MIN).toBe(15);
  });

  it('simulates the observed tables with the measured cycle time', () => {
    // Two tables turning over every 6 minutes, the last two still running.
    const history = sorted(
      [0, 1, 2, 3, 4, 5].flatMap((slot) =>
        run(slot + 1, Math.floor(slot / 2) * 6 + (slot % 2), 6),
      ),
    );
    const stillOut = [
      ev(7, 'queue_added', 'queued', 0),
      ev(7, 'queue_status', 'called', 18),
      ev(8, 'queue_added', 'queued', 0),
      ev(8, 'queue_status', 'called', 19),
    ];
    const now = T0 + 20 * MIN;
    const plan = planEstimates({
      analysis: analyzeTimingEvents(sorted([...history, ...stillOut])),
      queued: queuedItems(4),
      active: [
        { queueType: 'seeding', startedAt: T0 + 18 * MIN },
        { queueType: 'seeding', startedAt: T0 + 19 * MIN },
      ],
      now,
    });

    expect(plan.model).toMatchObject({
      mode: 'measured',
      confidence: 'medium',
      parallelism: 2,
      cycle_seconds: 360,
      active_count: 2,
      sample_count: 6,
    });
    // Tables free at 08:24 and 08:25, then again one cycle later.
    expect(plan.estimates.map((e) => (e.estimatedAt - T0) / MIN)).toEqual([
      24, 25, 30, 31,
    ]);
    for (const estimate of plan.estimates) {
      expect(estimate.earliestAt).toBeLessThanOrEqual(estimate.estimatedAt);
      expect(estimate.latestAt).toBeGreaterThanOrEqual(estimate.estimatedAt);
    }
  });

  it('calls the first queued matches now when tables are free', () => {
    const history = sorted(
      [0, 1, 2, 3, 4, 5].flatMap((slot) =>
        run(slot + 1, Math.floor(slot / 2) * 6 + (slot % 2), 6),
      ),
    );
    const now = T0 + 30 * MIN;
    const plan = planEstimates({
      analysis: analyzeTimingEvents(history),
      queued: queuedItems(3),
      active: [],
      now,
    });

    expect(plan.estimates.map((e) => (e.estimatedAt - now) / MIN)).toEqual([
      0, 0, 6,
    ]);
  });

  it('does not call a team on two tables at once', () => {
    const history = sorted(
      [0, 1, 2, 3, 4, 5].flatMap((slot) =>
        run(slot + 1, Math.floor(slot / 2) * 6 + (slot % 2), 6),
      ),
    );
    const now = T0 + 30 * MIN;
    const plan = planEstimates({
      analysis: analyzeTimingEvents(history),
      queued: [
        { id: 1, queueType: 'bracket', teamIds: [10, 20] },
        { id: 2, queueType: 'bracket', teamIds: [10, 30] },
        { id: 3, queueType: 'bracket', teamIds: [40, 50] },
      ],
      active: [],
      now,
    });

    // Both tables are free, but team 10 plays game 1 first: game 3 takes
    // the second table meanwhile and is called ahead of game 2.
    expect(
      plan.estimates.map((e) => [e.id, e.ahead, (e.estimatedAt - now) / MIN]),
    ).toEqual([
      [1, 0, 0],
      [3, 1, 0],
      [2, 2, 6],
    ]);
  });

  it('keeps the teams of an overdue match busy', () => {
    const history = sorted([1, 2, 3].flatMap((n) => run(n, n * 10, 5)));
    const now = T0 + 300 * MIN;
    const plan = planEstimates({
      analysis: analyzeTimingEvents(history),
      queued: [{ id: 1, queueType: 'bracket', teamIds: [10, 20] }],
      active: [
        { queueType: 'bracket', startedAt: now - 120 * MIN, teamIds: [10, 30] },
      ],
      now,
    });

    // The stale match frees its table, not team 10.
    expect(plan.estimates[0].estimatedAt).toBeGreaterThan(now);
  });

  it('waits for a team that is still on a table', () => {
    const history = sorted(
      [0, 1, 2, 3, 4, 5].flatMap((slot) =>
        run(slot + 1, Math.floor(slot / 2) * 6 + (slot % 2), 6),
      ),
    );
    const now = T0 + 30 * MIN;
    const plan = planEstimates({
      analysis: analyzeTimingEvents(history),
      queued: [{ id: 1, queueType: 'bracket', teamIds: [10, 20] }],
      active: [
        { queueType: 'bracket', startedAt: now - 2 * MIN, teamIds: [10, 30] },
      ],
      now,
    });

    expect((plan.estimates[0].estimatedAt - now) / MIN).toBe(4);
  });

  it('gives an overdue active match a little more time, not none', () => {
    const history = sorted([1, 2, 3].flatMap((n) => run(n, n * 10, 5)));
    const now = T0 + 100 * MIN;
    const plan = planEstimates({
      analysis: analyzeTimingEvents(history),
      queued: queuedItems(1),
      active: [{ queueType: 'seeding', startedAt: now - 8 * MIN }],
      now,
    });

    expect((plan.estimates[0].estimatedAt - now) / MIN).toBe(1);
  });

  it('does not let a stale active match block the queue', () => {
    const history = sorted([1, 2, 3].flatMap((n) => run(n, n * 10, 5)));
    const now = T0 + 300 * MIN;
    const plan = planEstimates({
      analysis: analyzeTimingEvents(history),
      queued: queuedItems(1),
      active: [{ queueType: 'seeding', startedAt: now - 120 * MIN }],
      now,
    });

    expect(plan.estimates[0].estimatedAt).toBe(now);
    expect(plan.model.active_count).toBe(1);
  });

  it('uses a per-type cycle time once that type has enough samples', () => {
    const seeding = [1, 2, 3].flatMap((n) => run(n, n * 10, 4));
    const bracket = [1, 2, 3].flatMap((n) =>
      run(n, 50 + n * 10, 8).map((event) => ({
        ...event,
        queue_type: 'bracket',
        seeding_team_id: null,
        seeding_round: null,
        bracket_game_id: n,
      })),
    );
    const now = T0 + 200 * MIN;
    const plan = planEstimates({
      analysis: analyzeTimingEvents(sorted([...seeding, ...bracket])),
      queued: [
        { id: 1, queueType: 'bracket' },
        { id: 2, queueType: 'seeding' },
        { id: 3, queueType: 'seeding' },
      ],
      active: [],
      now,
    });

    expect(plan.model.cycle_seconds_by_type).toEqual({
      seeding: 240,
      bracket: 480,
      double_seeding: 360,
    });
    expect(plan.estimates.map((e) => (e.estimatedAt - now) / MIN)).toEqual([
      0, 8, 12,
    ]);
  });

  it('falls back to the completion pace when matches are never called', () => {
    const events = [0, 4, 8, 12, 16].map((minute, index) =>
      ev(index + 1, 'queue_added', 'scored', minute),
    );
    const now = T0 + 17 * MIN;
    const plan = planEstimates({
      analysis: analyzeTimingEvents(events),
      queued: queuedItems(3),
      active: [],
      now,
    });

    expect(plan.model).toMatchObject({
      mode: 'throughput',
      confidence: 'low',
      parallelism: 1,
      cycle_seconds: 240,
    });
    expect(plan.estimates.map((e) => (e.estimatedAt - now) / MIN)).toEqual([
      0, 4, 8,
    ]);
  });
});
