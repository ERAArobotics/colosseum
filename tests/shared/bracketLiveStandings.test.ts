import { describe, expect, it } from 'vitest';
import {
  deriveLiveStandings,
  type LiveStandingGame,
} from '../../src/shared/bracketLiveStandings';

const game = (
  side: LiveStandingGame['bracket_side'],
  round: number,
  loser: number | null,
  status = 'completed',
): LiveStandingGame => ({
  bracket_side: side,
  round_number: round,
  status,
  loser_id: loser,
});

const TEAMS = [1, 2, 3, 4, 5, 6, 7, 8];

describe('deriveLiveStandings', () => {
  it('keeps every team in the winners bracket before any game', () => {
    const standings = deriveLiveStandings(TEAMS, [
      game('winners', 1, null, 'ready'),
    ]);
    expect(standings.get(1)).toEqual({
      state: 'winners',
      rank: null,
      rankCeiling: 8,
    });
  });

  it('moves a team to redemption after its first loss', () => {
    const standings = deriveLiveStandings(TEAMS, [game('winners', 1, 5)]);
    expect(standings.get(5)?.state).toBe('redemption');
    expect(standings.get(5)?.rankCeiling).toBe(8);
  });

  it('places teams tied once their elimination round is over', () => {
    const standings = deriveLiveStandings(TEAMS, [
      game('winners', 1, 5),
      game('winners', 1, 6),
      game('winners', 1, 7),
      game('winners', 1, 8),
      game('losers', 1, 7),
      game('losers', 1, 8),
      game('losers', 2, null, 'pending'),
    ]);
    expect(standings.get(7)).toEqual({
      state: 'eliminated',
      rank: 7,
      rankCeiling: null,
    });
    expect(standings.get(8)?.rank).toBe(7);
    expect(standings.get(1)?.rankCeiling).toBe(6);
  });

  it('withholds the place while the elimination round is still open', () => {
    const standings = deriveLiveStandings(TEAMS, [
      game('winners', 1, 7),
      game('winners', 1, 8),
      game('losers', 1, 7),
      game('losers', 1, null, 'ready'),
    ]);
    expect(standings.get(7)).toEqual({
      state: 'eliminated',
      rank: null,
      rankCeiling: null,
    });
  });

  it('treats a bye as settled and ignores it as a loss', () => {
    const standings = deriveLiveStandings(TEAMS, [
      game('winners', 1, 8),
      game('losers', 1, 8),
      game('losers', 1, null, 'bye'),
    ]);
    expect(standings.get(8)?.rank).toBe(8);
  });

  it('places the team that loses the final second', () => {
    const standings = deriveLiveStandings(
      [1, 2],
      [game('winners', 1, 2), game('finals', 1, 2)],
    );
    expect(standings.get(2)).toEqual({
      state: 'eliminated',
      rank: 2,
      rankCeiling: null,
    });
    expect(standings.get(1)).toEqual({
      state: 'champion',
      rank: 1,
      rankCeiling: null,
    });
  });
});
