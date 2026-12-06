import { useEffect, useMemo, useState } from 'react';
import type {
  QueueEstimateItem,
  QueueEstimateModel,
  QueueEstimatesResponse,
} from '@shared/queueTiming';
import { ApiError, apiFetch } from '../utils/api';

const DEFAULT_POLL_INTERVAL_MS = 30_000;
/** Polls missed before the last estimates are no longer worth showing. */
const MAX_MISSED_POLLS = 3;

export interface QueueEstimates {
  model: QueueEstimateModel | null;
  items: QueueEstimateItem[];
  byQueueItemId: Map<number, QueueEstimateItem>;
}

const NO_ITEMS: QueueEstimateItem[] = [];

/**
 * Estimated call times for an event's queued matches.
 *
 * Refetches when `refreshKey` changes (pass the queue state so an admin
 * action is reflected at once) and on a slow poll, because the estimates
 * move with the clock even when the queue does not change. A failed poll
 * keeps the last estimates for a few intervals only, since their waits are
 * relative to when they were fetched; a 404 (event archived or gone) drops
 * them at once.
 */
export function useQueueEstimates(
  eventId: number | null,
  refreshKey: unknown = null,
  pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS,
): QueueEstimates {
  const [fetched, setFetched] = useState<{
    response: QueueEstimatesResponse;
    receivedAt: number;
  } | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const maxAgeMs = pollIntervalMs * MAX_MISSED_POLLS;
    const interval = window.setInterval(() => {
      setFetched((prev) =>
        prev && Date.now() - prev.receivedAt > maxAgeMs ? null : prev,
      );
      if (!document.hidden) setTick((value) => value + 1);
    }, pollIntervalMs);
    return () => window.clearInterval(interval);
  }, [pollIntervalMs]);

  useEffect(() => {
    if (eventId == null) return;
    const controller = new AbortController();
    apiFetch<QueueEstimatesResponse>(`/api/timing/event/${eventId}/estimates`, {
      signal: controller.signal,
    })
      .then((response) => setFetched({ response, receivedAt: Date.now() }))
      // Estimates are a courtesy: a transient failure keeps the last ones
      // until they expire, but a gone event has none.
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) {
          setFetched(null);
        }
      });
    return () => controller.abort();
  }, [eventId, refreshKey, tick]);

  // A response for a previously selected event must not label this one.
  const response = fetched?.response ?? null;
  const current = response?.event_id === eventId ? response : null;
  return useMemo(
    () => ({
      model: current?.model ?? null,
      items: current?.items ?? NO_ITEMS,
      byQueueItemId: new Map(
        (current?.items ?? NO_ITEMS).map((item) => [item.queue_item_id, item]),
      ),
    }),
    [current],
  );
}
