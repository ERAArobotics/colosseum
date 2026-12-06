import { useEffect, useMemo, useState } from 'react';
import type {
  QueueEstimateItem,
  QueueEstimateModel,
  QueueEstimatesResponse,
} from '@shared/queueTiming';
import { apiFetch } from '../utils/api';

const DEFAULT_POLL_INTERVAL_MS = 30_000;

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
 * move with the clock even when the queue does not change.
 */
export function useQueueEstimates(
  eventId: number | null,
  refreshKey: unknown = null,
  pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS,
): QueueEstimates {
  const [response, setResponse] = useState<QueueEstimatesResponse | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const interval = window.setInterval(() => {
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
      .then(setResponse)
      // Estimates are a courtesy: on failure the last ones stay on screen.
      .catch(() => {});
    return () => controller.abort();
  }, [eventId, refreshKey, tick]);

  // A response for a previously selected event must not label this one.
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
