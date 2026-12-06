import { useEffect } from 'react';
import { apiFetch } from '../utils/api';

export interface ScoresheetMatchRef {
  eventId: number | null | undefined;
  gameQueueId?: number | null;
  bracketGameId?: number | null;
  doubleSeedingMatchId?: number | null;
}

/**
 * Tells the server when a judge selects a match on a scoresheet, so the
 * time spent filling it in can be measured. Fire-and-forget: a failure here
 * must never get in the way of scoring.
 */
export function useScoresheetOpenedTiming({
  eventId,
  gameQueueId = null,
  bracketGameId = null,
  doubleSeedingMatchId = null,
}: ScoresheetMatchRef): void {
  useEffect(() => {
    if (!eventId) return;
    if (
      gameQueueId == null &&
      bracketGameId == null &&
      doubleSeedingMatchId == null
    ) {
      return;
    }
    apiFetch('/api/timing/scoresheet-opened', {
      method: 'POST',
      body: {
        eventId,
        game_queue_id: gameQueueId,
        bracket_game_id: bracketGameId,
        double_seeding_match_id: doubleSeedingMatchId,
      },
    }).catch(() => {});
  }, [eventId, gameQueueId, bracketGameId, doubleSeedingMatchId]);
}
