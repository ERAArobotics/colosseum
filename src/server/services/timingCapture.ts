import type { Request } from 'express';
import type { Database, Transaction } from '../database/connection';
import type { AuthRequest } from '../middleware/auth';

export interface TimingActor {
  userId: number | null;
  /** Free-form origin of the change, e.g. `admin` or `judge`. */
  source: string;
}

export function timingActorFromRequest(
  req: Request,
  source = 'admin',
): TimingActor {
  const userId = Number((req as AuthRequest).user?.id);
  return { userId: Number.isInteger(userId) ? userId : null, source };
}

/**
 * Run `fn` in a transaction whose `timing_events` rows are attributed to
 * `actor`. The capture triggers read the two settings below; `set_config`
 * with `is_local` scopes them to this transaction, so they cannot leak to
 * the next user of the pooled connection.
 */
export function withTimingActor<T>(
  db: Database,
  actor: TimingActor,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.get(
      `SELECT set_config('colosseum.timing_actor', ?, true),
              set_config('colosseum.timing_source', ?, true)`,
      [actor.userId == null ? '' : String(actor.userId), actor.source],
    );
    return fn(tx);
  });
}

export interface ScoresheetOpenedInput {
  eventId: number;
  gameQueueId?: number | null;
  bracketGameId?: number | null;
  doubleSeedingMatchId?: number | null;
  actor: TimingActor;
}

interface QueueSubjectRow {
  id: number;
  queue_type: string;
  bracket_game_id: number | null;
  seeding_team_id: number | null;
  seeding_round: number | null;
  double_seeding_match_id: number | null;
  status: string;
  table_number: number | null;
  queue_position: number;
}

/**
 * Record that a judge selected a match on a scoresheet. Returns false when
 * the reference does not resolve to a match of this event; nothing is
 * written then.
 */
export async function recordScoresheetOpened(
  db: Database,
  input: ScoresheetOpenedInput,
): Promise<boolean> {
  const { eventId, actor } = input;
  let queueItem: QueueSubjectRow | undefined;
  let queueType: string;
  let bracketGameId: number | null = null;
  let doubleSeedingMatchId: number | null = null;

  if (input.gameQueueId != null) {
    queueItem = await db.get<QueueSubjectRow>(
      'SELECT * FROM game_queue WHERE id = ? AND event_id = ?',
      [input.gameQueueId, eventId],
    );
    if (!queueItem) return false;
    queueType = queueItem.queue_type;
    bracketGameId = queueItem.bracket_game_id;
    doubleSeedingMatchId = queueItem.double_seeding_match_id;
  } else if (input.bracketGameId != null) {
    const game = await db.get(
      `SELECT bg.id FROM bracket_games bg
       JOIN brackets b ON b.id = bg.bracket_id
       WHERE bg.id = ? AND b.event_id = ?`,
      [input.bracketGameId, eventId],
    );
    if (!game) return false;
    queueType = 'bracket';
    bracketGameId = input.bracketGameId;
    queueItem = await db.get<QueueSubjectRow>(
      'SELECT * FROM game_queue WHERE event_id = ? AND bracket_game_id = ?',
      [eventId, bracketGameId],
    );
  } else if (input.doubleSeedingMatchId != null) {
    const match = await db.get(
      'SELECT id FROM double_seeding_matches WHERE id = ? AND event_id = ?',
      [input.doubleSeedingMatchId, eventId],
    );
    if (!match) return false;
    queueType = 'double_seeding';
    doubleSeedingMatchId = input.doubleSeedingMatchId;
    queueItem = await db.get<QueueSubjectRow>(
      `SELECT * FROM game_queue
       WHERE event_id = ? AND double_seeding_match_id = ?`,
      [eventId, doubleSeedingMatchId],
    );
  } else {
    return false;
  }

  await db.run(
    `INSERT INTO timing_events (
       event_id, kind, queue_item_id, queue_type, bracket_game_id,
       seeding_team_id, seeding_round, double_seeding_match_id,
       from_status, to_status, table_number, queue_position,
       actor_user_id, source
     ) VALUES (?, 'scoresheet_opened', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      eventId,
      queueItem?.id ?? null,
      queueType,
      bracketGameId,
      queueItem?.seeding_team_id ?? null,
      queueItem?.seeding_round ?? null,
      doubleSeedingMatchId,
      queueItem?.status ?? null,
      queueItem?.status ?? null,
      queueItem?.table_number ?? null,
      queueItem?.queue_position ?? null,
      actor.userId,
      actor.source,
    ],
  );
  return true;
}
