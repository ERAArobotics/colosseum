import type { SchemaModule } from './types';

/**
 * Append-only match-day timing log.
 *
 * Rows are written by database triggers rather than by the routes, because
 * queue, score and bracket state is changed from many code paths (admin
 * routes, score accept/revert, the queue repair sync). A trigger sees every
 * one of them, including paths added later.
 *
 * Subject columns (`queue_item_id`, `bracket_game_id`, ...) deliberately have
 * no foreign keys: queue rows are deleted and re-created by the sync, and the
 * history has to outlive them.
 *
 * Attribution comes from two transaction-local settings, set by
 * `withTimingActor`: `colosseum.timing_actor` and `colosseum.timing_source`.
 * Changes made outside such a transaction are recorded as source `system`.
 */
const ACTOR_SQL = `NULLIF(current_setting('colosseum.timing_actor', true), '')::INTEGER`;
const SOURCE_SQL = `COALESCE(NULLIF(current_setting('colosseum.timing_source', true), ''), 'system')`;

export const timingSchema: SchemaModule = {
  name: 'timing',
  tables: [
    `
      CREATE TABLE IF NOT EXISTS timing_events (
        id SERIAL PRIMARY KEY,
        event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        queue_item_id INTEGER,
        queue_type TEXT,
        bracket_game_id INTEGER,
        seeding_team_id INTEGER,
        seeding_round INTEGER,
        double_seeding_match_id INTEGER,
        score_submission_id INTEGER,
        from_status TEXT,
        to_status TEXT,
        table_number INTEGER,
        queue_position INTEGER,
        actor_user_id INTEGER,
        source TEXT NOT NULL DEFAULT 'system',
        occurred_at TIMESTAMP NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC')
      )
    `,
  ],
  triggers: [
    `
      CREATE OR REPLACE FUNCTION timing_capture_game_queue()
      RETURNS TRIGGER AS $$
      DECLARE
        item game_queue%ROWTYPE;
        v_kind TEXT;
        v_from TEXT;
        v_to TEXT;
        v_table INTEGER;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          -- A cascade from a deleted event: the log rows go with it, and
          -- inserting one here would violate the event foreign key.
          IF NOT EXISTS (SELECT 1 FROM events WHERE id = OLD.event_id) THEN
            RETURN OLD;
          END IF;
          item := OLD;
          v_kind := 'queue_removed';
          v_from := OLD.status;
          v_table := OLD.table_number;
        ELSIF TG_OP = 'INSERT' THEN
          item := NEW;
          v_kind := 'queue_added';
          v_to := NEW.status;
          v_table := NEW.table_number;
        ELSE
          item := NEW;
          v_from := OLD.status;
          v_to := NEW.status;
          IF OLD.status IS DISTINCT FROM NEW.status THEN
            v_kind := 'queue_status';
            -- Scoring clears table_number in the same statement; the table
            -- the match ran on is the one it had just before.
            v_table := COALESCE(NEW.table_number, OLD.table_number);
          ELSIF NEW.called_at IS NOT NULL
                AND OLD.called_at IS DISTINCT FROM NEW.called_at THEN
            v_kind := 'queue_recalled';
            v_table := NEW.table_number;
          ELSIF OLD.table_number IS DISTINCT FROM NEW.table_number THEN
            v_kind := 'queue_table';
            v_table := NEW.table_number;
          ELSE
            RETURN NEW;
          END IF;
        END IF;

        INSERT INTO timing_events (
          event_id, kind, queue_item_id, queue_type, bracket_game_id,
          seeding_team_id, seeding_round, double_seeding_match_id,
          from_status, to_status, table_number, queue_position,
          actor_user_id, source
        ) VALUES (
          item.event_id, v_kind, item.id, item.queue_type, item.bracket_game_id,
          item.seeding_team_id, item.seeding_round, item.double_seeding_match_id,
          v_from, v_to, v_table, item.queue_position,
          ${ACTOR_SQL}, ${SOURCE_SQL}
        );
        RETURN item;
      END;
      $$ LANGUAGE plpgsql
    `,
    `
      DROP TRIGGER IF EXISTS timing_capture_game_queue_insert_delete ON game_queue;
      CREATE TRIGGER timing_capture_game_queue_insert_delete
        AFTER INSERT OR DELETE ON game_queue
        FOR EACH ROW
        EXECUTE FUNCTION timing_capture_game_queue()
    `,
    `
      DROP TRIGGER IF EXISTS timing_capture_game_queue_update ON game_queue;
      CREATE TRIGGER timing_capture_game_queue_update
        AFTER UPDATE ON game_queue
        FOR EACH ROW
        WHEN (
          OLD.status IS DISTINCT FROM NEW.status
          OR OLD.called_at IS DISTINCT FROM NEW.called_at
          OR OLD.table_number IS DISTINCT FROM NEW.table_number
        )
        EXECUTE FUNCTION timing_capture_game_queue()
    `,
    `
      CREATE OR REPLACE FUNCTION timing_capture_score_submission()
      RETURNS TRIGGER AS $$
      DECLARE
        sub score_submissions%ROWTYPE;
        v_kind TEXT;
        v_from TEXT;
        v_to TEXT;
        v_event_id INTEGER;
        v_actor INTEGER;
        v_queue_type TEXT;
        v_bracket_game_id INTEGER;
        v_ds_match_id INTEGER;
        v_team_id INTEGER;
        v_round INTEGER;
        v_queue_id INTEGER;
        v_seeding_score_id INTEGER;
        queue_row game_queue%ROWTYPE;
        seeding_row seeding_scores%ROWTYPE;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          sub := OLD;
          v_kind := 'score_deleted';
          v_from := OLD.status;
        ELSIF TG_OP = 'INSERT' THEN
          sub := NEW;
          v_kind := 'score_submitted';
          v_to := NEW.status;
        ELSE
          sub := NEW;
          v_from := OLD.status;
          v_to := NEW.status;
          v_kind := CASE NEW.status
            WHEN 'accepted' THEN 'score_accepted'
            WHEN 'rejected' THEN 'score_rejected'
            WHEN 'pending' THEN 'score_reverted'
            ELSE 'score_status'
          END;
        END IF;

        SELECT id INTO v_event_id FROM events WHERE id = sub.event_id;
        -- reviewed_by names whoever accepted or rejected the row; on a
        -- delete or revert it is stale, and the request actor did it.
        v_actor := CASE
          WHEN TG_OP <> 'DELETE' AND sub.status IN ('accepted', 'rejected')
            THEN COALESCE(sub.reviewed_by, ${ACTOR_SQL})
          ELSE ${ACTOR_SQL}
        END;
        v_queue_type := sub.score_type;
        v_bracket_game_id := sub.bracket_game_id;
        v_ds_match_id := sub.double_seeding_match_id;

        -- A revert clears links the log still needs (seeding_score_id).
        v_queue_id := sub.game_queue_id;
        v_seeding_score_id := sub.seeding_score_id;
        IF TG_OP = 'UPDATE' THEN
          v_queue_id := COALESCE(NEW.game_queue_id, OLD.game_queue_id);
          v_seeding_score_id := COALESCE(NEW.seeding_score_id, OLD.seeding_score_id);
        END IF;

        -- Accepting a score deletes its queue row. SELECT INTO with no row
        -- would null every target, so read into a row and copy on FOUND.
        IF v_queue_id IS NOT NULL THEN
          SELECT * INTO queue_row FROM game_queue WHERE id = v_queue_id;
          IF FOUND THEN
            v_queue_type := COALESCE(v_queue_type, queue_row.queue_type);
            v_bracket_game_id := COALESCE(v_bracket_game_id, queue_row.bracket_game_id);
            v_ds_match_id := COALESCE(v_ds_match_id, queue_row.double_seeding_match_id);
            v_team_id := queue_row.seeding_team_id;
            v_round := queue_row.seeding_round;
          END IF;
        END IF;
        IF v_team_id IS NULL AND v_seeding_score_id IS NOT NULL THEN
          SELECT * INTO seeding_row FROM seeding_scores WHERE id = v_seeding_score_id;
          IF FOUND THEN
            v_team_id := seeding_row.team_id;
            v_round := seeding_row.round_number;
          END IF;
        END IF;

        INSERT INTO timing_events (
          event_id, kind, queue_item_id, queue_type, bracket_game_id,
          seeding_team_id, seeding_round, double_seeding_match_id,
          score_submission_id, from_status, to_status, actor_user_id, source
        ) VALUES (
          v_event_id, v_kind, v_queue_id, v_queue_type, v_bracket_game_id,
          v_team_id, v_round, v_ds_match_id,
          sub.id, v_from, v_to, v_actor, ${SOURCE_SQL}
        );
        RETURN sub;
      END;
      $$ LANGUAGE plpgsql
    `,
    `
      DROP TRIGGER IF EXISTS timing_capture_score_submission_insert_delete ON score_submissions;
      CREATE TRIGGER timing_capture_score_submission_insert_delete
        AFTER INSERT OR DELETE ON score_submissions
        FOR EACH ROW
        EXECUTE FUNCTION timing_capture_score_submission()
    `,
    `
      DROP TRIGGER IF EXISTS timing_capture_score_submission_update ON score_submissions;
      CREATE TRIGGER timing_capture_score_submission_update
        AFTER UPDATE ON score_submissions
        FOR EACH ROW
        WHEN (OLD.status IS DISTINCT FROM NEW.status)
        EXECUTE FUNCTION timing_capture_score_submission()
    `,
    `
      CREATE OR REPLACE FUNCTION timing_capture_bracket_game()
      RETURNS TRIGGER AS $$
      DECLARE
        v_event_id INTEGER;
        v_kind TEXT;
      BEGIN
        SELECT b.event_id INTO v_event_id FROM brackets b WHERE b.id = NEW.bracket_id;
        v_kind := CASE
          WHEN NEW.status = 'in_progress' THEN 'bracket_game_started'
          WHEN NEW.status = 'completed' THEN 'bracket_game_completed'
          WHEN OLD.status = 'completed' THEN 'bracket_game_reopened'
          ELSE 'bracket_game_status'
        END;
        INSERT INTO timing_events (
          event_id, kind, queue_type, bracket_game_id, score_submission_id,
          from_status, to_status, actor_user_id, source
        ) VALUES (
          v_event_id, v_kind, 'bracket', NEW.id, NEW.score_submission_id,
          OLD.status, NEW.status, ${ACTOR_SQL}, ${SOURCE_SQL}
        );
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `,
    `
      DROP TRIGGER IF EXISTS timing_capture_bracket_game_update ON bracket_games;
      CREATE TRIGGER timing_capture_bracket_game_update
        AFTER UPDATE ON bracket_games
        FOR EACH ROW
        WHEN (OLD.status IS DISTINCT FROM NEW.status)
        EXECUTE FUNCTION timing_capture_bracket_game()
    `,
    `
      CREATE OR REPLACE FUNCTION timing_capture_double_seeding_match()
      RETURNS TRIGGER AS $$
      DECLARE
        v_kind TEXT;
      BEGIN
        v_kind := CASE
          WHEN NEW.status = 'in_progress' THEN 'double_seeding_match_started'
          WHEN NEW.status = 'completed' THEN 'double_seeding_match_completed'
          WHEN OLD.status = 'completed' THEN 'double_seeding_match_reopened'
          ELSE 'double_seeding_match_status'
        END;
        INSERT INTO timing_events (
          event_id, kind, queue_type, double_seeding_match_id,
          score_submission_id, from_status, to_status, actor_user_id, source
        ) VALUES (
          NEW.event_id, v_kind, 'double_seeding', NEW.id,
          NEW.score_submission_id, OLD.status, NEW.status,
          ${ACTOR_SQL}, ${SOURCE_SQL}
        );
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `,
    `
      DROP TRIGGER IF EXISTS timing_capture_double_seeding_match_update ON double_seeding_matches;
      CREATE TRIGGER timing_capture_double_seeding_match_update
        AFTER UPDATE ON double_seeding_matches
        FOR EACH ROW
        WHEN (OLD.status IS DISTINCT FROM NEW.status)
        EXECUTE FUNCTION timing_capture_double_seeding_match()
    `,
    `
      CREATE OR REPLACE FUNCTION timing_capture_seeding_score()
      RETURNS TRIGGER AS $$
      DECLARE
        score_row seeding_scores%ROWTYPE;
        v_event_id INTEGER;
        v_old_score INTEGER;
        v_new_score INTEGER;
        v_submission_id INTEGER;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          score_row := OLD;
          v_old_score := OLD.score;
        ELSIF TG_OP = 'INSERT' THEN
          score_row := NEW;
          v_new_score := NEW.score;
        ELSE
          score_row := NEW;
          v_old_score := OLD.score;
          v_new_score := NEW.score;
        END IF;
        -- Clearing a score also clears score_submission_id (BEFORE trigger),
        -- but the log should name the submission whose result went away.
        v_submission_id := score_row.score_submission_id;
        IF TG_OP = 'UPDATE' THEN
          v_submission_id := COALESCE(NEW.score_submission_id, OLD.score_submission_id);
        END IF;
        IF v_old_score IS NOT DISTINCT FROM v_new_score THEN
          RETURN score_row;
        END IF;

        SELECT t.event_id INTO v_event_id FROM teams t WHERE t.id = score_row.team_id;
        -- The team is gone when this is a cascade from a deleted team or event.
        IF v_event_id IS NULL THEN
          RETURN score_row;
        END IF;

        INSERT INTO timing_events (
          event_id, kind, queue_type, seeding_team_id, seeding_round,
          score_submission_id, actor_user_id, source
        ) VALUES (
          v_event_id,
          CASE
            WHEN v_new_score IS NULL THEN 'seeding_score_cleared'
            WHEN v_old_score IS NOT NULL THEN 'seeding_score_changed'
            ELSE 'seeding_score_recorded'
          END,
          'seeding', score_row.team_id, score_row.round_number,
          v_submission_id, ${ACTOR_SQL}, ${SOURCE_SQL}
        );
        RETURN score_row;
      END;
      $$ LANGUAGE plpgsql
    `,
    `
      DROP TRIGGER IF EXISTS timing_capture_seeding_score_write ON seeding_scores;
      CREATE TRIGGER timing_capture_seeding_score_write
        AFTER INSERT OR UPDATE OR DELETE ON seeding_scores
        FOR EACH ROW
        EXECUTE FUNCTION timing_capture_seeding_score()
    `,
  ],
  indexes: [
    `CREATE INDEX IF NOT EXISTS idx_timing_events_event_time ON timing_events(event_id, occurred_at, id)`,
    `CREATE INDEX IF NOT EXISTS idx_timing_events_event_kind ON timing_events(event_id, kind)`,
    `CREATE INDEX IF NOT EXISTS idx_timing_events_queue_item ON timing_events(queue_item_id)`,
  ],
};
