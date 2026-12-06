import express, { Request, Response } from 'express';
import {
  requireAuth,
  requireJudgeSession,
  AuthRequest,
} from '../middleware/auth';
import { getDatabase } from '../database/connection';
import { isEventArchived } from '../utils/eventVisibility';
import {
  getCachedQueueEstimates,
  getQueueTimingStats,
} from '../services/queueTiming';
import {
  recordScoresheetOpened,
  timingActorFromRequest,
} from '../services/timingCapture';

const router = express.Router();

const DEFAULT_EVENT_LOG_LIMIT = 500;
const MAX_EVENT_LOG_LIMIT = 5000;

function parseId(value: unknown): number | null {
  const id = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// GET /api/timing/event/:eventId/estimates - estimated call time per queued
// match. Public, so teams can see roughly when they are up.
router.get('/event/:eventId/estimates', async (req: Request, res: Response) => {
  const eventId = parseId(req.params.eventId);
  if (eventId === null) {
    return res.status(400).json({ error: 'Invalid event ID' });
  }
  if (await isEventArchived(eventId)) {
    return res.status(404).json({ error: 'Event not found' });
  }
  const db = await getDatabase();
  res.set('Cache-Control', 'no-cache');
  res.json(await getCachedQueueEstimates(db, eventId));
});

// GET /api/timing/event/:eventId/stats - measured durations for the event
router.get(
  '/event/:eventId/stats',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    const eventId = parseId(req.params.eventId);
    if (eventId === null) {
      return res.status(400).json({ error: 'Invalid event ID' });
    }
    const db = await getDatabase();
    res.json(await getQueueTimingStats(db, eventId));
  },
);

// GET /api/timing/event/:eventId/events - the raw timing log, newest first
router.get(
  '/event/:eventId/events',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    const eventId = parseId(req.params.eventId);
    if (eventId === null) {
      return res.status(400).json({ error: 'Invalid event ID' });
    }
    const limit = Math.min(
      parseId(req.query.limit) ?? DEFAULT_EVENT_LOG_LIMIT,
      MAX_EVENT_LOG_LIMIT,
    );
    const offset = parseId(req.query.offset) ?? 0;
    const kind = typeof req.query.kind === 'string' ? req.query.kind : null;

    const db = await getDatabase();
    const events = await db.all(
      `SELECT te.*, u.name AS actor_name
       FROM timing_events te
       LEFT JOIN users u ON u.id = te.actor_user_id
       WHERE te.event_id = ? ${kind ? 'AND te.kind = ?' : ''}
       ORDER BY te.occurred_at DESC, te.id DESC
       LIMIT ? OFFSET ?`,
      [eventId, ...(kind ? [kind] : []), limit, offset],
    );
    res.json(events);
  },
);

// POST /api/timing/scoresheet-opened - a judge selected a match to score
router.post(
  '/scoresheet-opened',
  requireJudgeSession,
  async (req: Request, res: Response) => {
    const eventId = parseId(req.body?.eventId);
    if (eventId === null) {
      return res.status(400).json({ error: 'eventId is required' });
    }
    const gameQueueId = parseId(req.body.game_queue_id);
    const bracketGameId = parseId(req.body.bracket_game_id);
    const doubleSeedingMatchId = parseId(req.body.double_seeding_match_id);
    if (
      gameQueueId === null &&
      bracketGameId === null &&
      doubleSeedingMatchId === null
    ) {
      return res.status(400).json({
        error:
          'game_queue_id, bracket_game_id or double_seeding_match_id is required',
      });
    }

    const db = await getDatabase();
    const recorded = await recordScoresheetOpened(db, {
      eventId,
      gameQueueId,
      bracketGameId,
      doubleSeedingMatchId,
      actor: timingActorFromRequest(
        req,
        req.isAuthenticated?.() ? 'admin' : 'judge',
      ),
    });
    if (!recorded) {
      return res.status(404).json({ error: 'Match not found for this event' });
    }
    res.status(204).send();
  },
);

export default router;
