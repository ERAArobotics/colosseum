/**
 * Standings of a double-elimination bracket while it is still being played.
 * A team is out after its second loss, and the losers-bracket round of that
 * loss already fixes its final place, so places appear as teams drop out.
 */

export type LiveBracketState =
  | 'winners'
  | 'redemption'
  | 'eliminated'
  | 'champion';

export interface LiveStandingGame {
  bracket_side: 'winners' | 'losers' | 'finals' | null;
  round_number: number | null;
  status: string | null;
  loser_id: number | null;
}

export interface LiveStanding {
  state: LiveBracketState;
  /** Final place of an eliminated team, once its elimination round is over. */
  rank: number | null;
  /** A team still playing finishes no worse than this place. */
  rankCeiling: number | null;
}

const ELIMINATING_LOSSES = 2;

const isSettled = (game: LiveStandingGame) =>
  game.status === 'completed' || game.status === 'bye';

export function deriveLiveStandings(
  teamIds: number[],
  games: LiveStandingGame[],
): Map<number, LiveStanding> {
  const losses = new Map<number, LiveStandingGame[]>();
  for (const game of games) {
    if (game.status !== 'completed' || game.loser_id == null) continue;
    const list = losses.get(game.loser_id) ?? [];
    list.push(game);
    losses.set(game.loser_id, list);
  }

  const eliminationRound = new Map<number, number>();
  const finalists = new Set<number>();
  for (const [teamId, lost] of losses) {
    if (lost.length < ELIMINATING_LOSSES) continue;
    const losersSide = lost.filter((game) => game.bracket_side === 'losers');
    if (losersSide.length > 0) {
      eliminationRound.set(
        teamId,
        Math.max(...losersSide.map((game) => game.round_number ?? 0)),
      );
    } else {
      finalists.add(teamId);
    }
  }

  const openLosersRounds = games
    .filter((game) => game.bracket_side === 'losers' && !isSettled(game))
    .map((game) => game.round_number ?? 0);
  const firstOpenRound =
    openLosersRounds.length > 0 ? Math.min(...openLosersRounds) : Infinity;

  const teamCount = teamIds.length;
  const eliminatedCount = eliminationRound.size + finalists.size;
  const aliveCount = teamCount - eliminatedCount;

  // A team still playing can at worst go out in the first open losers round,
  // sharing the place of everyone that round and the ones before it
  // eliminate. Every losers game except a bye eliminates its loser. Counting
  // the teams already out would overpromise when games on several tables
  // finish out of order (a later round decided while an earlier one is open).
  let rankCeiling = aliveCount;
  if (Number.isFinite(firstOpenRound)) {
    const outThroughFirstOpen = games.filter(
      (game) =>
        game.bracket_side === 'losers' &&
        game.status !== 'bye' &&
        (game.round_number ?? 0) <= firstOpenRound,
    ).length;
    rankCeiling = Math.max(aliveCount, teamCount + 1 - outThroughFirstOpen);
  }
  const standings = new Map<number, LiveStanding>();

  for (const teamId of teamIds) {
    const round = eliminationRound.get(teamId);
    if (round !== undefined) {
      const outByThen = [...eliminationRound.values()].filter(
        (other) => other <= round,
      ).length;
      standings.set(teamId, {
        state: 'eliminated',
        // Later eliminations in an unfinished round would still shift the place.
        rank: round < firstOpenRound ? teamCount + 1 - outByThen : null,
        rankCeiling: null,
      });
    } else if (finalists.has(teamId)) {
      standings.set(teamId, {
        state: 'eliminated',
        rank: 2,
        rankCeiling: null,
      });
    } else if (aliveCount === 1 && teamCount > 1) {
      standings.set(teamId, { state: 'champion', rank: 1, rankCeiling: null });
    } else {
      standings.set(teamId, {
        state:
          (losses.get(teamId)?.length ?? 0) === 0 ? 'winners' : 'redemption',
        rank: null,
        rankCeiling,
      });
    }
  }
  return standings;
}
