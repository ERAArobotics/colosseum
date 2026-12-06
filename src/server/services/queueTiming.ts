import type { Database } from '../database/connection';
import {
  TIMING_QUEUE_TYPES,
  type QueueEstimateItem,
  type QueueEstimateTeam,
  type QueueEstimatesResponse,
  type QueueTimingStatsResponse,
  type TableTimingStats,
  type TimingQueueType,
} from '../../shared/queueTiming';
import {
  analyzeTimingEvents,
  cycleDuration,
  planEstimates,
  subjectKey,
  summarizeCycles,
  summarizeDurations,
  type ActiveQueueItem,
  type CycleAnalysis,
  type QueuedQueueItem,
  type TimingEventRow,
} from './queueTimingModel';
import { ensureQueueFresh } from './queueSync';

const QUEUE_EVENT_KINDS = [
  'queue_added',
  'queue_status',
  'queue_recalled',
  'queue_table',
  'queue_removed',
  'scoresheet_opened',
];
/** Enough for several hundred matches; older history adds nothing here. */
const ESTIMATE_EVENT_LIMIT = 5000;
const ESTIMATE_CACHE_TTL_MS = 10_000;

interface TimingEventRecord extends TimingEventRow {
  score_submission_id: number | null;
}

async function loadTimingEvents(
  db: Database,
  eventId: number,
  kinds: readonly string[] | null,
  limit: number | null,
): Promise<TimingEventRecord[]> {
  const kindFilter = kinds
    ? `AND kind IN (${kinds.map(() => '?').join(',')})`
    : '';
  if (limit == null) {
    return db.all<TimingEventRecord>(
      `SELECT id, kind, queue_type, bracket_game_id, seeding_team_id,
              seeding_round, double_seeding_match_id, score_submission_id,
              to_status, table_number, occurred_at
       FROM timing_events
       WHERE event_id = ? ${kindFilter}
       ORDER BY occurred_at ASC, id ASC`,
      [eventId, ...(kinds ?? [])],
    );
  }
  return db.all<TimingEventRecord>(
    `SELECT * FROM (
       SELECT id, kind, queue_type, bracket_game_id, seeding_team_id,
              seeding_round, double_seeding_match_id, score_submission_id,
              to_status, table_number, occurred_at
       FROM timing_events
       WHERE event_id = ? ${kindFilter}
       ORDER BY occurred_at DESC, id DESC
       LIMIT ?
     ) recent
     ORDER BY occurred_at ASC, id ASC`,
    [eventId, ...(kinds ?? []), limit],
  );
}

interface OpenQueueRow {
  id: number;
  queue_type: TimingQueueType;
  queue_position: number;
  status: string;
  called_at: Date | null;
  updated_at: Date | null;
  bracket_game_id: number | null;
  seeding_team_id: number | null;
  seeding_round: number | null;
  double_seeding_match_id: number | null;
  game_number: number | null;
  round_name: string | null;
  bracket_name: string | null;
  double_seeding_round: number | null;
  double_seeding_match_number: number | null;
  team1_id: number | null;
  team1_number: number | null;
  team1_name: string | null;
  team2_id: number | null;
  team2_number: number | null;
  team2_name: string | null;
}

async function loadOpenQueue(
  db: Database,
  eventId: number,
): Promise<OpenQueueRow[]> {
  return db.all<OpenQueueRow>(
    `SELECT gq.id, gq.queue_type, gq.queue_position, gq.status, gq.called_at,
            gq.updated_at, gq.bracket_game_id, gq.seeding_team_id,
            gq.seeding_round, gq.double_seeding_match_id,
            bg.game_number, bg.round_name, b.name AS bracket_name,
            dsm.round_number AS double_seeding_round,
            dsm.match_number AS double_seeding_match_number,
            t1.id AS team1_id, t1.team_number AS team1_number,
            COALESCE(t1.display_name, t1.team_name) AS team1_name,
            t2.id AS team2_id, t2.team_number AS team2_number,
            COALESCE(t2.display_name, t2.team_name) AS team2_name
     FROM game_queue gq
     LEFT JOIN bracket_games bg ON bg.id = gq.bracket_game_id
     LEFT JOIN brackets b ON b.id = bg.bracket_id
     LEFT JOIN double_seeding_matches dsm ON dsm.id = gq.double_seeding_match_id
     LEFT JOIN teams t1
       ON t1.id = COALESCE(gq.seeding_team_id, bg.team1_id, dsm.team1_id)
     LEFT JOIN teams t2 ON t2.id = COALESCE(bg.team2_id, dsm.team2_id)
     WHERE gq.event_id = ?
       AND gq.status IN ('queued', 'called', 'arrived', 'on_table')
     ORDER BY gq.queue_position ASC, gq.id ASC`,
    [eventId],
  );
}

function queueItemLabel(row: OpenQueueRow): string {
  if (row.queue_type === 'seeding') {
    return `Seeding, round ${row.seeding_round}`;
  }
  if (row.queue_type === 'double_seeding') {
    return `Double seeding, round ${row.double_seeding_round}, match ${row.double_seeding_match_number}`;
  }
  const game = `Game ${row.game_number}`;
  return row.bracket_name ? `${row.bracket_name}, ${game}` : game;
}

function queueItemTeams(row: OpenQueueRow): QueueEstimateTeam[] {
  const teams: QueueEstimateTeam[] = [];
  if (row.team1_id != null) {
    teams.push({
      id: row.team1_id,
      team_number: row.team1_number,
      team_name: row.team1_name,
    });
  }
  if (row.team2_id != null) {
    teams.push({
      id: row.team2_id,
      team_number: row.team2_number,
      team_name: row.team2_name,
    });
  }
  return teams;
}

interface QueuePlanInput {
  queued: QueuedQueueItem[];
  active: ActiveQueueItem[];
}

function queuePlanInput(
  rows: OpenQueueRow[],
  analysis: CycleAnalysis,
  now: number,
): QueuePlanInput {
  const openSince = new Map<string, number>();
  for (const interval of analysis.intervals) {
    if (interval.end == null) openSince.set(interval.subject, interval.start);
  }

  const queued: QueuedQueueItem[] = [];
  const active: ActiveQueueItem[] = [];
  for (const row of rows) {
    const teamIds = queueItemTeams(row).map((team) => team.id);
    if (row.status === 'queued') {
      queued.push({ id: row.id, queueType: row.queue_type, teamIds });
      continue;
    }
    const key = subjectKey(row);
    const startedAt =
      (key ? openSince.get(key) : undefined) ??
      row.called_at?.getTime() ??
      row.updated_at?.getTime() ??
      now;
    active.push({ queueType: row.queue_type, startedAt, teamIds });
  }
  return { queued, active };
}

/** The newest queue events the forecast model is fitted on. */
function estimateWindow(
  events: readonly TimingEventRecord[],
): TimingEventRecord[] {
  return events
    .filter((event) => QUEUE_EVENT_KINDS.includes(event.kind))
    .slice(-ESTIMATE_EVENT_LIMIT);
}

export async function getQueueEstimates(
  db: Database,
  eventId: number,
  now: Date = new Date(),
): Promise<QueueEstimatesResponse> {
  const [events, rows] = await Promise.all([
    loadTimingEvents(db, eventId, QUEUE_EVENT_KINDS, ESTIMATE_EVENT_LIMIT),
    loadOpenQueue(db, eventId),
  ]);
  const nowMs = now.getTime();
  const analysis = analyzeTimingEvents(events);
  const input = queuePlanInput(rows, analysis, nowMs);
  const plan = planEstimates({
    analysis,
    queued: input.queued,
    active: input.active,
    now: nowMs,
  });

  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const items: QueueEstimateItem[] = plan.estimates.map((estimate) => {
    const row = rowsById.get(estimate.id)!;
    return {
      queue_item_id: row.id,
      queue_type: row.queue_type,
      queue_position: row.queue_position,
      ahead: estimate.ahead,
      label: queueItemLabel(row),
      teams: queueItemTeams(row),
      estimated_call_at: new Date(estimate.estimatedAt).toISOString(),
      earliest_call_at: new Date(estimate.earliestAt).toISOString(),
      latest_call_at: new Date(estimate.latestAt).toISOString(),
      estimated_wait_seconds: Math.round((estimate.estimatedAt - nowMs) / 1000),
    };
  });

  return {
    event_id: eventId,
    generated_at: now.toISOString(),
    model: plan.model,
    items,
  };
}

interface CachedEstimates {
  version: number;
  cachedAt: number;
  response: QueueEstimatesResponse;
}

// Keyed by adapter so each database (and each test) has its own cache.
const estimateCache = new WeakMap<Database, Map<number, CachedEstimates>>();
// One computation per event and queue version, shared by concurrent polls.
const estimateInflight = new WeakMap<
  Database,
  Map<string, Promise<QueueEstimatesResponse>>
>();

/**
 * `getQueueEstimates` behind a short cache for the polled public endpoint.
 * An entry is reused only while the queue version is unchanged, so an admin
 * action shows up on the next request; the TTL bounds how far the
 * "now"-relative estimates may lag. A queue flagged dirty is repaired first,
 * as on the regular queue endpoint, so ETAs never come from stale rows.
 */
export async function getCachedQueueEstimates(
  db: Database,
  eventId: number,
): Promise<QueueEstimatesResponse> {
  const version = await ensureQueueFresh(db, eventId);
  let cache = estimateCache.get(db);
  if (!cache) {
    cache = new Map();
    estimateCache.set(db, cache);
  }
  const hit = cache.get(eventId);
  const nowMs = Date.now();
  if (
    hit &&
    hit.version === version &&
    nowMs - hit.cachedAt < ESTIMATE_CACHE_TTL_MS
  ) {
    return hit.response;
  }

  let inflight = estimateInflight.get(db);
  if (!inflight) {
    inflight = new Map();
    estimateInflight.set(db, inflight);
  }
  const key = `${eventId}:${version}`;
  let pending = inflight.get(key);
  if (!pending) {
    const entries = cache;
    const requests = inflight;
    pending = getQueueEstimates(db, eventId, new Date(nowMs))
      .then((response) => {
        entries.set(eventId, { version, cachedAt: nowMs, response });
        return response;
      })
      .finally(() => requests.delete(key));
    inflight.set(key, pending);
  }
  return pending;
}

function scoreReviewStats(
  events: readonly TimingEventRecord[],
): QueueTimingStatsResponse['score_review'] {
  const submittedAt = new Map<number, number>();
  const reviewed = new Set<number>();
  const reviewSeconds: number[] = [];
  const counts = { submitted: 0, accepted: 0, rejected: 0, reverted: 0 };

  for (const event of events) {
    const submissionId = event.score_submission_id;
    if (submissionId == null) continue;
    const at = event.occurred_at.getTime();
    if (event.kind === 'score_submitted') {
      counts.submitted++;
      submittedAt.set(submissionId, at);
    } else if (event.kind === 'score_reverted') {
      counts.reverted++;
    } else if (
      event.kind === 'score_accepted' ||
      event.kind === 'score_rejected'
    ) {
      counts[event.kind === 'score_accepted' ? 'accepted' : 'rejected']++;
      const submitted = submittedAt.get(submissionId);
      if (submitted != null && !reviewed.has(submissionId)) {
        reviewed.add(submissionId);
        reviewSeconds.push((at - submitted) / 1000);
      }
    }
  }

  return {
    ...counts,
    submitted_to_reviewed: summarizeDurations(reviewSeconds),
  };
}

export async function getQueueTimingStats(
  db: Database,
  eventId: number,
  now: Date = new Date(),
): Promise<QueueTimingStatsResponse> {
  // Event totals cover the whole event; only the forecast model is limited
  // to the same recent window the public estimates use.
  const [events, rows] = await Promise.all([
    loadTimingEvents(db, eventId, null, null),
    loadOpenQueue(db, eventId),
  ]);
  const nowMs = now.getTime();
  const { cycles } = analyzeTimingEvents(events);
  const modelAnalysis = analyzeTimingEvents(estimateWindow(events));
  const input = queuePlanInput(rows, modelAnalysis, nowMs);
  const { model } = planEstimates({
    analysis: modelAnalysis,
    queued: input.queued,
    active: input.active,
    now: nowMs,
  });

  const byQueueType = Object.fromEntries(
    TIMING_QUEUE_TYPES.map((type) => {
      const ofType = cycles.filter((cycle) => cycle.queueType === type);
      return [
        type,
        {
          completed_cycles: ofType.length,
          durations: summarizeCycles(ofType),
        },
      ];
    }),
  ) as QueueTimingStatsResponse['by_queue_type'];

  const tableNumbers = Array.from(
    new Set(
      cycles
        .map((cycle) => cycle.table)
        .filter((table): table is number => table != null),
    ),
  ).sort((a, b) => a - b);
  const byTable: TableTimingStats[] = tableNumbers.map((tableNumber) => {
    const onTable = cycles.filter((cycle) => cycle.table === tableNumber);
    return {
      table_number: tableNumber,
      completed_cycles: onTable.length,
      called_to_scored: summarizeDurations(
        onTable
          .map((cycle) => cycleDuration(cycle, 'called_to_scored'))
          .filter((value): value is number => value != null),
      ),
    };
  });

  const hourAgo = nowMs - 60 * 60 * 1000;
  return {
    event_id: eventId,
    generated_at: now.toISOString(),
    events: {
      count: events.length,
      first_at: events[0]?.occurred_at.toISOString() ?? null,
      last_at: events[events.length - 1]?.occurred_at.toISOString() ?? null,
    },
    completed_cycles: cycles.length,
    completed_last_hour: cycles.filter(
      (cycle) => cycle.scoredAt > hourAgo && cycle.scoredAt <= nowMs,
    ).length,
    overall: summarizeCycles(cycles),
    by_queue_type: byQueueType,
    by_table: byTable,
    score_review: scoreReviewStats(events),
    model,
  };
}
