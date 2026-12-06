/**
 * Timing capture (the `timing_events` triggers) and the /api/timing routes.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Express } from 'express';
import { createTestDb, TestDb } from '../sql/helpers/testDb';
import {
  __setTestDatabaseAdapter,
  type Database,
} from '../../src/server/database/connection';
import {
  createTestApp,
  startServer,
  TestServerHandle,
  http,
} from './helpers/testServer';
import {
  seedBracket,
  seedBracketGame,
  seedEvent,
  seedQueueItem,
  seedScoreSubmission,
  seedScoresheetTemplate,
  seedSeedingScore,
  seedTeam,
  seedUser,
} from './helpers/seed';
import apiRoutes from '../../src/server/routes/api';
import queueRoutes from '../../src/server/routes/queue';
import scoresRoutes from '../../src/server/routes/scores';
import timingRoutes from '../../src/server/routes/timing';
import { JUDGE_SESSION_TTL_MS } from '../../src/server/middleware/auth';
import { resetAllRateLimiters } from '../../src/server/middleware/rateLimit';
import { withTimingActor } from '../../src/server/services/timingCapture';
import {
  getCachedQueueEstimates,
  getQueueEstimates,
} from '../../src/server/services/queueTiming';
import type {
  QueueEstimatesResponse,
  QueueTimingStatsResponse,
} from '../../src/shared/queueTiming';

interface TimingRow {
  id: number;
  event_id: number | null;
  kind: string;
  queue_item_id: number | null;
  queue_type: string | null;
  bracket_game_id: number | null;
  seeding_team_id: number | null;
  seeding_round: number | null;
  double_seeding_match_id: number | null;
  score_submission_id: number | null;
  from_status: string | null;
  to_status: string | null;
  table_number: number | null;
  actor_user_id: number | null;
  source: string;
  occurred_at: Date;
}

function timingRows(db: Database, kindPrefix = ''): Promise<TimingRow[]> {
  return db.all<TimingRow>(
    `SELECT * FROM timing_events WHERE kind LIKE ? ORDER BY id ASC`,
    [`${kindPrefix}%`],
  );
}

function mountRoutes(app: Express): void {
  app.use('/api/timing', timingRoutes);
  app.use('/api', apiRoutes);
  app.use('/queue', queueRoutes);
  app.use('/scores', scoresRoutes);
}

describe('Timing capture and estimates', () => {
  let testDb: TestDb;
  let db: Database;
  let server: TestServerHandle;
  let baseUrl: string;
  let adminId: number;
  const extraServers: TestServerHandle[] = [];

  async function startExtraServer(
    options: Parameters<typeof createTestApp>[0] = {},
  ): Promise<string> {
    const app = createTestApp(options);
    mountRoutes(app);
    const handle = await startServer(app);
    extraServers.push(handle);
    return handle.baseUrl;
  }

  beforeEach(async () => {
    testDb = await createTestDb();
    db = testDb.db;
    __setTestDatabaseAdapter(db);
    resetAllRateLimiters();

    adminId = (await seedUser(db, { is_admin: true })).id;
    const app = createTestApp({ user: { id: adminId, is_admin: true } });
    mountRoutes(app);
    server = await startServer(app);
    baseUrl = server.baseUrl;
  });

  afterEach(async () => {
    await server.close();
    await Promise.all(extraServers.splice(0).map((extra) => extra.close()));
    __setTestDatabaseAdapter(null);
    testDb.close();
    resetAllRateLimiters();
  });

  async function seedSeedingItem(
    eventId: number,
    teamNumber: number,
    position: number,
    status = 'queued',
  ) {
    const team = await seedTeam(db, {
      event_id: eventId,
      team_number: teamNumber,
      team_name: `Team ${teamNumber}`,
    });
    const item = await seedQueueItem(db, {
      event_id: eventId,
      queue_type: 'seeding',
      queue_position: position,
      seeding_team_id: team.id,
      seeding_round: 1,
      status,
    });
    return { team, item };
  }

  describe('queue transitions', () => {
    it('records every status change with actor, source and table', async () => {
      const event = await seedEvent(db);
      const { team, item } = await seedSeedingItem(event.id, 7, 1);

      await http.patch(`${baseUrl}/queue/${item.id}/call`, {
        table_number: 2,
      });
      await http.patch(`${baseUrl}/queue/${item.id}`, { status: 'arrived' });
      await http.patch(`${baseUrl}/queue/${item.id}`, { status: 'on_table' });
      await http.patch(`${baseUrl}/queue/${item.id}`, { status: 'queued' });

      const rows = await timingRows(db, 'queue_');
      expect(
        rows.map((row) => [
          row.kind,
          row.from_status,
          row.to_status,
          row.table_number,
          row.actor_user_id,
          row.source,
        ]),
      ).toEqual([
        ['queue_added', null, 'queued', null, null, 'system'],
        ['queue_status', 'queued', 'called', 2, adminId, 'admin'],
        ['queue_status', 'called', 'arrived', 2, adminId, 'admin'],
        ['queue_status', 'arrived', 'on_table', 2, adminId, 'admin'],
        ['queue_status', 'on_table', 'queued', 2, adminId, 'admin'],
      ]);
      for (const row of rows) {
        expect(row).toMatchObject({
          event_id: event.id,
          queue_item_id: item.id,
          queue_type: 'seeding',
          seeding_team_id: team.id,
          seeding_round: 1,
        });
        expect(row.occurred_at).toBeInstanceOf(Date);
      }
      const times = rows.map((row) => row.occurred_at.getTime());
      expect([...times].sort((a, b) => a - b)).toEqual(times);
      expect(Math.abs(times[times.length - 1] - Date.now())).toBeLessThan(
        60_000,
      );
    });

    it('records a re-call and a table change, but not a reorder', async () => {
      const event = await seedEvent(db);
      const { item } = await seedSeedingItem(event.id, 7, 1);
      await http.patch(`${baseUrl}/queue/${item.id}/call`, {});
      await db.run(
        `UPDATE game_queue SET called_at = called_at + INTERVAL '1 minute' WHERE id = ?`,
        [item.id],
      );
      await http.patch(`${baseUrl}/queue/${item.id}`, { table_number: 4 });
      await db.run('UPDATE game_queue SET queue_position = 9 WHERE id = ?', [
        item.id,
      ]);

      const rows = await timingRows(db, 'queue_');
      expect(rows.map((row) => [row.kind, row.table_number])).toEqual([
        ['queue_added', null],
        ['queue_status', null],
        ['queue_recalled', null],
        ['queue_table', 4],
      ]);
    });

    it('keeps the table on the scored event although scoring clears it', async () => {
      const event = await seedEvent(db);
      const { item } = await seedSeedingItem(event.id, 7, 1);
      await http.patch(`${baseUrl}/queue/${item.id}/call`, {
        table_number: 3,
      });
      await db.run(
        `UPDATE game_queue SET status = 'scored', called_at = NULL, table_number = NULL WHERE id = ?`,
        [item.id],
      );

      const scored = (await timingRows(db, 'queue_status')).pop()!;
      expect(scored).toMatchObject({
        from_status: 'called',
        to_status: 'scored',
        table_number: 3,
        source: 'system',
        actor_user_id: null,
      });
    });

    it('records removal and keeps the history of the deleted row', async () => {
      const event = await seedEvent(db);
      const { item } = await seedSeedingItem(event.id, 7, 1);
      const res = await http.delete(`${baseUrl}/queue/${item.id}`);
      expect(res.status).toBe(204);

      const rows = await timingRows(db, 'queue_');
      expect(rows.map((row) => row.kind)).toEqual([
        'queue_added',
        'queue_removed',
      ]);
      expect(rows[1]).toMatchObject({
        queue_item_id: item.id,
        from_status: 'queued',
        actor_user_id: adminId,
        source: 'admin',
      });
    });

    it('does not leak the actor to later changes on the same connection', async () => {
      const event = await seedEvent(db);
      const { item } = await seedSeedingItem(event.id, 7, 1);
      await withTimingActor(db, { userId: adminId, source: 'admin' }, (tx) =>
        tx.run(`UPDATE game_queue SET status = 'called' WHERE id = ?`, [
          item.id,
        ]),
      );
      // Enough plain statements to reuse every pooled connection.
      for (const status of ['arrived', 'on_table', 'called', 'arrived']) {
        await db.run('UPDATE game_queue SET status = ? WHERE id = ?', [
          status,
          item.id,
        ]);
      }

      const rows = await timingRows(db, 'queue_status');
      expect(rows[0]).toMatchObject({ actor_user_id: adminId });
      for (const row of rows.slice(1)) {
        expect(row).toMatchObject({ actor_user_id: null, source: 'system' });
      }
    });

    it('lets an event with timing history be deleted', async () => {
      const event = await seedEvent(db);
      const other = await seedEvent(db, { name: 'Other' });
      await seedSeedingItem(event.id, 7, 1);
      const kept = await seedSeedingItem(other.id, 8, 1);

      await db.run('DELETE FROM events WHERE id = ?', [event.id]);

      const rows = await timingRows(db);
      expect(rows.map((row) => row.queue_item_id)).toEqual([kept.item.id]);
    });
  });

  describe('scores, bracket games and seeding scores', () => {
    it('records submission, queue scoring and review of a judged run', async () => {
      const event = await seedEvent(db);
      const { team, item } = await seedSeedingItem(event.id, 99, 1);
      await http.patch(`${baseUrl}/queue/${item.id}/call`, {
        table_number: 1,
      });
      const template = await seedScoresheetTemplate(db, { created_by: null });

      const submit = await http.post<{ id: number }>(
        `${baseUrl}/api/scores/submit`,
        {
          templateId: template.id,
          participantName: 'Team 99',
          matchId: '1',
          scoreData: {
            team_id: { value: team.id, type: 'number' },
            team_number: { value: 99, type: 'text' },
            round: { value: 1, type: 'number' },
            grand_total: { value: 180, type: 'calculated' },
          },
          eventId: event.id,
          scoreType: 'seeding',
          game_queue_id: item.id,
        },
      );
      expect(submit.status).toBe(200);
      const accept = await http.post(
        `${baseUrl}/scores/${submit.json.id}/accept-event`,
        {},
      );
      expect(accept.status).toBe(200);

      const rows = await timingRows(db);
      const kinds = rows.map((row) => row.kind);
      expect(kinds).toEqual(
        expect.arrayContaining([
          'score_submitted',
          'score_accepted',
          'seeding_score_recorded',
        ]),
      );
      expect(kinds.indexOf('score_submitted')).toBeLessThan(
        kinds.indexOf('score_accepted'),
      );

      expect(rows.find((row) => row.kind === 'score_submitted')).toMatchObject({
        event_id: event.id,
        score_submission_id: submit.json.id,
        queue_item_id: item.id,
        queue_type: 'seeding',
        seeding_team_id: team.id,
        seeding_round: 1,
        to_status: 'pending',
        source: 'judge',
      });
      expect(rows.find((row) => row.kind === 'score_accepted')).toMatchObject({
        from_status: 'pending',
        to_status: 'accepted',
        actor_user_id: adminId,
        source: 'admin',
        seeding_team_id: team.id,
      });
      expect(
        rows.find(
          (row) => row.kind === 'queue_status' && row.to_status === 'scored',
        ),
      ).toMatchObject({ from_status: 'called', table_number: 1 });
      expect(
        rows.find((row) => row.kind === 'seeding_score_recorded'),
      ).toMatchObject({
        event_id: event.id,
        seeding_team_id: team.id,
        seeding_round: 1,
        score_submission_id: submit.json.id,
        actor_user_id: adminId,
        source: 'admin',
      });
    });

    it('records rejection, revert and deletion of a submission', async () => {
      const event = await seedEvent(db);
      const template = await seedScoresheetTemplate(db);
      const submission = await seedScoreSubmission(db, {
        template_id: template.id,
        score_data: '{}',
        event_id: event.id,
        score_type: 'seeding',
      });

      await db.run(
        `UPDATE score_submissions SET status = 'rejected', reviewed_by = ? WHERE id = ?`,
        [adminId, submission.id],
      );
      await db.run(
        `UPDATE score_submissions SET status = 'pending', reviewed_by = NULL WHERE id = ?`,
        [submission.id],
      );
      await db.run(
        `UPDATE score_submissions SET score_data = '{"a":1}' WHERE id = ?`,
        [submission.id],
      );
      await db.run('DELETE FROM score_submissions WHERE id = ?', [
        submission.id,
      ]);

      const rows = await timingRows(db, 'score_');
      expect(
        rows.map((row) => [
          row.kind,
          row.from_status,
          row.to_status,
          row.actor_user_id,
        ]),
      ).toEqual([
        ['score_submitted', null, 'pending', null],
        ['score_rejected', 'pending', 'rejected', adminId],
        ['score_reverted', 'rejected', 'pending', null],
        ['score_deleted', 'pending', null, null],
      ]);
    });

    it('keeps the team of a seeding score whose link a revert clears', async () => {
      const event = await seedEvent(db);
      const team = await seedTeam(db, { event_id: event.id, team_number: 1 });
      const seeding = await seedSeedingScore(db, {
        team_id: team.id,
        round_number: 2,
      });
      const template = await seedScoresheetTemplate(db);
      const submission = await seedScoreSubmission(db, {
        template_id: template.id,
        score_data: '{}',
        event_id: event.id,
        score_type: 'seeding',
        seeding_score_id: seeding.id,
      });
      await db.run(
        `UPDATE score_submissions SET status = 'accepted', reviewed_by = ? WHERE id = ?`,
        [adminId, submission.id],
      );
      await db.run(
        `UPDATE score_submissions
         SET status = 'pending', reviewed_by = NULL, seeding_score_id = NULL
         WHERE id = ?`,
        [submission.id],
      );

      const rows = await timingRows(db, 'score_');
      expect(rows[rows.length - 1]).toMatchObject({
        kind: 'score_reverted',
        queue_type: 'seeding',
        seeding_team_id: team.id,
        seeding_round: 2,
      });
    });

    it('attributes a revert to the admin who made it', async () => {
      const event = await seedEvent(db);
      const template = await seedScoresheetTemplate(db);
      const submission = await seedScoreSubmission(db, {
        template_id: template.id,
        score_data: '{}',
        event_id: event.id,
        score_type: 'seeding',
      });
      await db.run(
        `UPDATE score_submissions SET status = 'accepted', reviewed_by = ? WHERE id = ?`,
        [adminId, submission.id],
      );

      const res = await http.post(
        `${baseUrl}/scores/${submission.id}/revert`,
        {},
      );
      expect(res.status).toBe(200);

      const rows = await timingRows(db, 'score_');
      expect(rows[rows.length - 1]).toMatchObject({
        kind: 'score_reverted',
        actor_user_id: adminId,
        source: 'admin',
      });
    });

    it('attributes a deletion to the deleting admin, not the reviewer', async () => {
      const event = await seedEvent(db);
      const template = await seedScoresheetTemplate(db);
      const submission = await seedScoreSubmission(db, {
        template_id: template.id,
        score_data: '{}',
        event_id: event.id,
        score_type: 'seeding',
      });
      const reviewerId = (
        await seedUser(db, {
          is_admin: true,
          email: 'reviewer@example.com',
          google_id: 'google-reviewer',
        })
      ).id;
      await db.run(
        `UPDATE score_submissions SET status = 'accepted', reviewed_by = ? WHERE id = ?`,
        [reviewerId, submission.id],
      );

      const res = await http.delete(`${baseUrl}/scores/${submission.id}`);
      expect(res.status).toBe(200);

      const rows = await timingRows(db, 'score_');
      expect(rows.map((row) => [row.kind, row.actor_user_id])).toEqual([
        ['score_submitted', null],
        ['score_accepted', reviewerId],
        ['score_deleted', adminId],
      ]);
    });

    it('records bracket game start, completion and reopening', async () => {
      const event = await seedEvent(db);
      const bracket = await seedBracket(db, { event_id: event.id });
      const game = await seedBracketGame(db, {
        bracket_id: bracket.id,
        game_number: 1,
        status: 'ready',
      });

      for (const status of ['in_progress', 'completed', 'ready']) {
        await db.run('UPDATE bracket_games SET status = ? WHERE id = ?', [
          status,
          game.id,
        ]);
      }
      await db.run('UPDATE bracket_games SET team1_score = 5 WHERE id = ?', [
        game.id,
      ]);

      const rows = await timingRows(db, 'bracket_game_');
      expect(
        rows.map((row) => [row.kind, row.from_status, row.to_status]),
      ).toEqual([
        ['bracket_game_started', 'ready', 'in_progress'],
        ['bracket_game_completed', 'in_progress', 'completed'],
        ['bracket_game_reopened', 'completed', 'ready'],
      ]);
      expect(rows[0]).toMatchObject({
        event_id: event.id,
        bracket_game_id: game.id,
        queue_type: 'bracket',
      });
    });

    it('records seeding scores being set, changed and cleared', async () => {
      const event = await seedEvent(db);
      const team = await seedTeam(db, { event_id: event.id, team_number: 1 });
      const empty = await seedSeedingScore(db, {
        team_id: team.id,
        round_number: 1,
      });
      expect(await timingRows(db, 'seeding_score_')).toEqual([]);

      await db.run('UPDATE seeding_scores SET score = 100 WHERE id = ?', [
        empty.id,
      ]);
      await db.run('UPDATE seeding_scores SET score = 120 WHERE id = ?', [
        empty.id,
      ]);
      await db.run('DELETE FROM seeding_scores WHERE id = ?', [empty.id]);

      const rows = await timingRows(db, 'seeding_score_');
      expect(rows.map((row) => row.kind)).toEqual([
        'seeding_score_recorded',
        'seeding_score_changed',
        'seeding_score_cleared',
      ]);
      expect(rows[0]).toMatchObject({
        event_id: event.id,
        seeding_team_id: team.id,
        seeding_round: 1,
      });
    });

    it('keeps the submission a cleared seeding score came from', async () => {
      const event = await seedEvent(db);
      const team = await seedTeam(db, { event_id: event.id, team_number: 1 });
      const template = await seedScoresheetTemplate(db);
      const submission = await seedScoreSubmission(db, {
        template_id: template.id,
        score_data: '{}',
        event_id: event.id,
        score_type: 'seeding',
      });
      const row = await seedSeedingScore(db, {
        team_id: team.id,
        round_number: 1,
      });
      await db.run(
        'UPDATE seeding_scores SET score = 100, score_submission_id = ? WHERE id = ?',
        [submission.id, row.id],
      );
      // A BEFORE trigger clears score_submission_id along with the score.
      await db.run('UPDATE seeding_scores SET score = NULL WHERE id = ?', [
        row.id,
      ]);

      const rows = await timingRows(db, 'seeding_score_');
      expect(rows.map((r) => [r.kind, r.score_submission_id])).toEqual([
        ['seeding_score_recorded', submission.id],
        ['seeding_score_cleared', submission.id],
      ]);
    });
  });

  describe('POST /api/timing/scoresheet-opened', () => {
    async function judgeServer(templateId: number, eventId: number) {
      return startExtraServer({
        judgeSession: {
          templateId,
          eventIds: [eventId],
          conversationKey: 'test-conversation-key',
          issuedAt: Date.now(),
          expiresAt: Date.now() + JUDGE_SESSION_TTL_MS,
        },
      });
    }

    it('records the open for a judge session', async () => {
      const event = await seedEvent(db);
      const { team, item } = await seedSeedingItem(event.id, 7, 1, 'called');
      const template = await seedScoresheetTemplate(db);
      const judgeUrl = await judgeServer(template.id, event.id);

      const res = await http.post(`${judgeUrl}/api/timing/scoresheet-opened`, {
        eventId: event.id,
        game_queue_id: item.id,
      });
      expect(res.status).toBe(204);

      const rows = await timingRows(db, 'scoresheet_opened');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        event_id: event.id,
        queue_item_id: item.id,
        queue_type: 'seeding',
        seeding_team_id: team.id,
        seeding_round: 1,
        to_status: 'called',
        actor_user_id: null,
        source: 'judge',
      });
    });

    it('resolves a bracket game to its queue item', async () => {
      const event = await seedEvent(db);
      const bracket = await seedBracket(db, { event_id: event.id });
      const game = await seedBracketGame(db, {
        bracket_id: bracket.id,
        game_number: 1,
      });
      const item = await seedQueueItem(db, {
        event_id: event.id,
        queue_type: 'bracket',
        queue_position: 1,
        bracket_game_id: game.id,
      });

      const res = await http.post(`${baseUrl}/api/timing/scoresheet-opened`, {
        eventId: event.id,
        bracket_game_id: game.id,
      });
      expect(res.status).toBe(204);
      expect((await timingRows(db, 'scoresheet_opened'))[0]).toMatchObject({
        queue_item_id: item.id,
        bracket_game_id: game.id,
        queue_type: 'bracket',
        actor_user_id: adminId,
        source: 'admin',
      });
    });

    it('rejects requests without a session, for another event, or for an unknown match', async () => {
      const event = await seedEvent(db);
      const other = await seedEvent(db, { name: 'Other' });
      const { item } = await seedSeedingItem(event.id, 7, 1);
      const template = await seedScoresheetTemplate(db);
      const anonymousUrl = await startExtraServer();
      const judgeUrl = await judgeServer(template.id, other.id);

      const body = { eventId: event.id, game_queue_id: item.id };
      const path = '/api/timing/scoresheet-opened';
      expect((await http.post(`${anonymousUrl}${path}`, body)).status).toBe(
        401,
      );
      expect((await http.post(`${judgeUrl}${path}`, body)).status).toBe(403);
      expect(
        (
          await http.post(`${judgeUrl}${path}`, {
            eventId: other.id,
            game_queue_id: item.id,
          })
        ).status,
      ).toBe(404);
      expect(
        (await http.post(`${baseUrl}${path}`, { eventId: event.id })).status,
      ).toBe(400);
      expect(await timingRows(db, 'scoresheet_opened')).toEqual([]);
    });
  });

  describe('estimates and statistics', () => {
    /**
     * Insert history directly, minutes before `base`, so the durations are
     * exact; the trigger-written rows of the seeded queue items stay in place.
     */
    async function logStatus(
      base: number,
      eventId: number,
      teamId: number,
      toStatus: string,
      minutesAgo: number,
      table: number | null = null,
    ): Promise<void> {
      await db.run(
        `INSERT INTO timing_events (
           event_id, kind, queue_type, seeding_team_id, seeding_round,
           to_status, table_number, occurred_at
         ) VALUES (?, 'queue_status', 'seeding', ?, 2, ?, ?, ?)`,
        [
          eventId,
          teamId,
          toStatus,
          table,
          new Date(base - minutesAgo * 60_000),
        ],
      );
    }

    async function seedHistory(eventId: number): Promise<void> {
      const base = Date.now();
      // Two tables, six-minute cycles, finished 2 and 1 minutes ago.
      const runs = [
        { calledAgo: 20, table: 1 },
        { calledAgo: 19, table: 2 },
        { calledAgo: 14, table: 1 },
        { calledAgo: 13, table: 2 },
        { calledAgo: 8, table: 1 },
        { calledAgo: 7, table: 2 },
      ];
      for (const [index, entry] of runs.entries()) {
        const team = await seedTeam(db, {
          event_id: eventId,
          team_number: 500 + index,
        });
        await logStatus(base, eventId, team.id, 'queued', 60);
        await logStatus(
          base,
          eventId,
          team.id,
          'called',
          entry.calledAgo,
          entry.table,
        );
        await logStatus(
          base,
          eventId,
          team.id,
          'scored',
          entry.calledAgo - 6,
          entry.table,
        );
      }
    }

    it('estimates call times for queued matches from measured cycles', async () => {
      const event = await seedEvent(db, { status: 'active' });
      await seedHistory(event.id);
      const first = await seedSeedingItem(event.id, 11, 1);
      const second = await seedSeedingItem(event.id, 12, 2);
      const third = await seedSeedingItem(event.id, 13, 3);

      const publicUrl = await startExtraServer();
      const res = await http.get<QueueEstimatesResponse>(
        `${publicUrl}/api/timing/event/${event.id}/estimates`,
      );

      expect(res.status).toBe(200);
      expect(res.json.model).toMatchObject({
        mode: 'measured',
        confidence: 'medium',
        parallelism: 2,
        tables_observed: 2,
        active_count: 0,
        queued_count: 3,
        cycle_seconds: 360,
        sample_count: 6,
      });
      expect(res.json.items.map((item) => item.queue_item_id)).toEqual([
        first.item.id,
        second.item.id,
        third.item.id,
      ]);
      expect(res.json.items.map((item) => item.estimated_wait_seconds)).toEqual(
        [0, 0, 360],
      );
      expect(res.json.items[2]).toMatchObject({
        queue_type: 'seeding',
        queue_position: 3,
        ahead: 2,
        label: 'Seeding, round 1',
        teams: [{ id: third.team.id, team_number: 13, team_name: 'Team 13' }],
      });
      const last = res.json.items[2];
      expect(Date.parse(last.estimated_call_at)).toBe(
        Date.parse(res.json.generated_at) + 360_000,
      );
      expect(Date.parse(last.earliest_call_at)).toBeLessThanOrEqual(
        Date.parse(last.estimated_call_at),
      );
      expect(Date.parse(last.latest_call_at)).toBeGreaterThanOrEqual(
        Date.parse(last.estimated_call_at),
      );
    });

    it('holds a table for a match that is currently called', async () => {
      const event = await seedEvent(db, { status: 'active' });
      await seedHistory(event.id);
      const active = await seedSeedingItem(event.id, 10, 1);
      const queued = await seedSeedingItem(event.id, 11, 2);
      await seedSeedingItem(event.id, 12, 3);
      await http.patch(`${baseUrl}/queue/${active.item.id}/call`, {
        table_number: 1,
      });

      const now = new Date();
      const estimates = await getQueueEstimates(db, event.id, now);

      expect(estimates.model).toMatchObject({
        parallelism: 2,
        active_count: 1,
        queued_count: 2,
      });
      expect(estimates.items[0]).toMatchObject({
        queue_item_id: queued.item.id,
        estimated_wait_seconds: 0,
      });
      // The second waits for whichever table frees first: both about one
      // cycle away, as one match was called just now.
      expect(estimates.items[1].estimated_wait_seconds).toBeGreaterThan(350);
      expect(estimates.items[1].estimated_wait_seconds).toBeLessThanOrEqual(
        360,
      );
    });

    it('answers from defaults for an event without history', async () => {
      const event = await seedEvent(db);
      await seedSeedingItem(event.id, 11, 1);
      await seedSeedingItem(event.id, 12, 2);

      const res = await http.get<QueueEstimatesResponse>(
        `${baseUrl}/api/timing/event/${event.id}/estimates`,
      );
      expect(res.json.model).toMatchObject({
        mode: 'default',
        confidence: 'low',
        parallelism: 1,
        cycle_seconds: 300,
      });
      expect(res.json.items.map((item) => item.estimated_wait_seconds)).toEqual(
        [0, 300],
      );
    });

    it('refreshes the cached estimates when the queue changes', async () => {
      const event = await seedEvent(db);
      const { item } = await seedSeedingItem(event.id, 11, 1);
      const url = `${baseUrl}/api/timing/event/${event.id}/estimates`;

      const before = await http.get<QueueEstimatesResponse>(url);
      const repeated = await http.get<QueueEstimatesResponse>(url);
      expect(repeated.json.generated_at).toBe(before.json.generated_at);

      await http.patch(`${baseUrl}/queue/${item.id}/call`, {});
      const after = await http.get<QueueEstimatesResponse>(url);
      expect(before.json.items).toHaveLength(1);
      expect(after.json.items).toHaveLength(0);
      expect(after.json.model.active_count).toBe(1);
    });

    it('shares one computation between concurrent polls', async () => {
      const event = await seedEvent(db);
      await seedSeedingItem(event.id, 11, 1);

      const [first, second] = await Promise.all([
        getCachedQueueEstimates(db, event.id),
        getCachedQueueEstimates(db, event.id),
      ]);
      expect(second).toBe(first);
    });

    it('hides archived and unknown events', async () => {
      const archived = await seedEvent(db, { status: 'archived' });
      for (const id of [archived.id, 9999, 'abc']) {
        const res = await http.get(
          `${baseUrl}/api/timing/event/${id}/estimates`,
        );
        expect(res.status).toBe(id === 'abc' ? 400 : 404);
      }
    });

    it('reports duration statistics per queue type and table', async () => {
      const event = await seedEvent(db, { status: 'active' });
      await seedHistory(event.id);
      const template = await seedScoresheetTemplate(db);
      const submission = await seedScoreSubmission(db, {
        template_id: template.id,
        score_data: '{}',
        event_id: event.id,
        score_type: 'seeding',
      });
      await db.run(
        `UPDATE score_submissions SET status = 'accepted', reviewed_by = ? WHERE id = ?`,
        [adminId, submission.id],
      );

      const res = await http.get<QueueTimingStatsResponse>(
        `${baseUrl}/api/timing/event/${event.id}/stats`,
      );

      expect(res.status).toBe(200);
      const stats = res.json;
      expect(stats.completed_cycles).toBe(6);
      expect(stats.completed_last_hour).toBe(6);
      expect(stats.events.count).toBe(20);
      expect(stats.overall.called_to_scored).toMatchObject({
        count: 6,
        median_seconds: 360,
        p25_seconds: 360,
        p75_seconds: 360,
      });
      expect(stats.overall.queued_to_called.median_seconds).toBe(2790);
      expect(stats.overall.called_to_arrived.count).toBe(0);
      expect(stats.by_queue_type.seeding.completed_cycles).toBe(6);
      expect(stats.by_queue_type.bracket.completed_cycles).toBe(0);
      expect(stats.by_table).toEqual([
        {
          table_number: 1,
          completed_cycles: 3,
          called_to_scored: expect.objectContaining({
            count: 3,
            median_seconds: 360,
          }),
        },
        {
          table_number: 2,
          completed_cycles: 3,
          called_to_scored: expect.objectContaining({ count: 3 }),
        },
      ]);
      expect(stats.score_review).toMatchObject({
        submitted: 1,
        accepted: 1,
        rejected: 0,
        reverted: 0,
      });
      expect(stats.score_review.submitted_to_reviewed.count).toBe(1);
      expect(stats.model.mode).toBe('measured');
    });

    it('requires authentication for statistics and the raw log', async () => {
      const event = await seedEvent(db);
      await seedSeedingItem(event.id, 11, 1);
      const anonymousUrl = await startExtraServer();

      for (const path of ['stats', 'events']) {
        const res = await http.get(
          `${anonymousUrl}/api/timing/event/${event.id}/${path}`,
        );
        expect(res.status).toBe(401);
      }

      const log = await http.get<Array<{ kind: string }>>(
        `${baseUrl}/api/timing/event/${event.id}/events?kind=queue_added`,
      );
      expect(log.status).toBe(200);
      expect(log.json.map((row) => row.kind)).toEqual(['queue_added']);
    });
  });
});
