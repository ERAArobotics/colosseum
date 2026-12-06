import type { QueueEstimateItem } from '@shared/queueTiming';
import { europeanTime, formatCalledAt } from '../../utils/dateUtils';

/** Below this wait the match is simply "up next", not at a clock time. */
const NOW_THRESHOLD_SECONDS = 60;

export function isUpNow(estimate: QueueEstimateItem): boolean {
  return estimate.estimated_wait_seconds < NOW_THRESHOLD_SECONDS;
}

export function formatEstimatedCall(estimate: QueueEstimateItem): string {
  return isUpNow(estimate)
    ? 'now'
    : `~${formatCalledAt(estimate.estimated_call_at)}`;
}

/**
 * `HH:mm–HH:mm`, or null when the range collapses to a single minute. Times
 * only: the estimate next to it already carries the date when it is not
 * today.
 */
export function formatEstimateRange(
  estimate: QueueEstimateItem,
): string | null {
  const earliest = europeanTime(new Date(estimate.earliest_call_at));
  const latest = europeanTime(new Date(estimate.latest_call_at));
  return earliest === latest ? null : `${earliest}–${latest}`;
}

export function formatMinutes(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  const minutes = seconds / 60;
  return `${minutes < 10 ? Math.round(minutes * 2) / 2 : Math.round(minutes)} min`;
}

export function formatWait(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}
