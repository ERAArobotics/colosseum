export type TimingQueueType = 'seeding' | 'bracket' | 'double_seeding';

export const TIMING_QUEUE_TYPES: readonly TimingQueueType[] = [
  'seeding',
  'bracket',
  'double_seeding',
];

export const TIMING_DURATION_KEYS = [
  'queued_to_called',
  'called_to_arrived',
  'arrived_to_on_table',
  'on_table_to_scored',
  'called_to_scored',
  'queued_to_scored',
  'scoresheet_open_to_scored',
] as const;

export type TimingDurationKey = (typeof TIMING_DURATION_KEYS)[number];

/** All values are seconds; they are null when `count` is 0. */
export interface DurationStats {
  count: number;
  median_seconds: number | null;
  p25_seconds: number | null;
  p75_seconds: number | null;
  mean_seconds: number | null;
  min_seconds: number | null;
  max_seconds: number | null;
}

export type TimingDurations = Record<TimingDurationKey, DurationStats>;

/**
 * - `measured`: enough called → scored cycles were observed to simulate the
 *   tables.
 * - `throughput`: matches are being scored without being called first, so
 *   only the pace of completions is known.
 * - `default`: no usable history yet; a fixed cycle time is assumed.
 */
export type EstimateMode = 'measured' | 'throughput' | 'default';

export type EstimateConfidence = 'low' | 'medium' | 'high';

export interface QueueEstimateModel {
  mode: EstimateMode;
  confidence: EstimateConfidence;
  /** Matches assumed to be in the called → scored pipeline at once. */
  parallelism: number;
  /** Distinct table numbers seen on recently called matches. */
  tables_observed: number;
  /** Matches currently called, arrived or on a table. */
  active_count: number;
  queued_count: number;
  /** Cycle time (called → scored) the estimate uses, across queue types. */
  cycle_seconds: number;
  cycle_seconds_by_type: Record<TimingQueueType, number>;
  /** Number of measured cycles behind `cycle_seconds`. */
  sample_count: number;
  /**
   * Latest call, arrival, table start or score (ISO 8601 UTC). Estimates for
   * a queue nobody is working on are not meaningful.
   */
  last_activity_at: string | null;
}

export interface QueueEstimateTeam {
  id: number;
  team_number: number | null;
  team_name: string | null;
}

export interface QueueEstimateItem {
  queue_item_id: number;
  queue_type: TimingQueueType;
  queue_position: number;
  /** Queued matches expected to be called before this one. */
  ahead: number;
  label: string;
  teams: QueueEstimateTeam[];
  /** ISO 8601 UTC. */
  estimated_call_at: string;
  earliest_call_at: string;
  latest_call_at: string;
  estimated_wait_seconds: number;
}

export interface QueueEstimatesResponse {
  event_id: number;
  /** ISO 8601 UTC; the "now" all waits are relative to. */
  generated_at: string;
  model: QueueEstimateModel;
  items: QueueEstimateItem[];
}

export interface TableTimingStats {
  table_number: number;
  completed_cycles: number;
  called_to_scored: DurationStats;
}

export interface QueueTimingStatsResponse {
  event_id: number;
  generated_at: string;
  events: {
    count: number;
    first_at: string | null;
    last_at: string | null;
  };
  completed_cycles: number;
  completed_last_hour: number;
  overall: TimingDurations;
  by_queue_type: Record<
    TimingQueueType,
    { completed_cycles: number; durations: TimingDurations }
  >;
  by_table: TableTimingStats[];
  score_review: {
    submitted: number;
    accepted: number;
    rejected: number;
    reverted: number;
    /** Submission → first accept or reject. */
    submitted_to_reviewed: DurationStats;
  };
  model: QueueEstimateModel;
}
