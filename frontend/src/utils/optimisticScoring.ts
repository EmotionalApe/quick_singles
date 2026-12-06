import type { Match, ScoringEventRequest, EventType, InningsScore, MatchStatus } from '../types/match';

export function oversToLegalBalls(overs: string): number {
  if (!overs) return 0;
  const parts = overs.split('.');
  const fullOvers = parseInt(parts[0], 10) || 0;
  const balls = parseInt(parts[1], 10) || 0;
  return fullOvers * 6 + balls;
}

export function legalBallsToOvers(totalBalls: number): string {
  const fullOvers = Math.floor(totalBalls / 6);
  const balls = totalBalls % 6;
  return `${fullOvers}.${balls}`;
}

export interface CalculatedEventDelta {
  runsAdded: number;
  isLegal: boolean;
  isWicket: boolean;
  token: string;
}

export function calculateEventDelta(
  type: EventType,
  runs?: number
): CalculatedEventDelta {
  const r = runs ?? 0;

  switch (type) {
    case 'RUN':
      return {
        runsAdded: r,
        isLegal: true,
        isWicket: false,
        token: String(r),
      };

    case 'WIDE': {
      const totalRuns = 1 + r;
      return {
        runsAdded: totalRuns,
        isLegal: false,
        isWicket: false,
        token: totalRuns === 1 ? 'WD' : `${totalRuns}WD`,
      };
    }

    case 'NO_BALL': {
      const totalRuns = 1 + r;
      return {
        runsAdded: totalRuns,
        isLegal: false,
        isWicket: false,
        token: r === 0 ? 'NB' : `NB+${r}`,
      };
    }

    case 'WICKET':
      return {
        runsAdded: r,
        isLegal: true,
        isWicket: true,
        token: r === 0 ? 'W' : `W+${r}`,
      };

    default:
      return {
        runsAdded: 0,
        isLegal: true,
        isWicket: false,
        token: '0',
      };
  }
}

/**
 * Optimistically projects the match state for an event.
 * Does not mutate the input match object.
 */
export function applyOptimisticEvent(
  match: Match,
  event: ScoringEventRequest
): Match {
  if (match.status !== 'INNINGS_1' && match.status !== 'INNINGS_2') {
    return match;
  }

  const { runsAdded, isLegal, isWicket, token } = calculateEventDelta(
    event.type,
    event.runs
  );

  const isFirstInnings = match.current_innings === 1;
  const activeInningsScore: InningsScore = isFirstInnings
    ? match.innings_1
    : match.innings_2;

  const currentBalls = oversToLegalBalls(activeInningsScore.overs);
  const newBalls = currentBalls + (isLegal ? 1 : 0);
  const newOvers = legalBallsToOvers(newBalls);
  const newScore = activeInningsScore.score + runsAdded;
  const newWickets = activeInningsScore.wickets + (isWicket ? 1 : 0);

  const updatedInningsScore: InningsScore = {
    score: newScore,
    wickets: newWickets,
    overs: newOvers,
  };

  const updatedRecentEvents = [
    ...(match.recent_events || []),
    token,
  ].slice(-12);

  let newStatus: MatchStatus = match.status;
  const maxBalls = match.overs_per_innings * 6;

  if (isFirstInnings) {
    if (newBalls >= maxBalls) {
      newStatus = 'INNINGS_BREAK';
    }
  } else {
    // Second innings: target reached or overs exhausted
    if (newScore > match.innings_1.score) {
      newStatus = 'COMPLETED';
    } else if (newBalls >= maxBalls) {
      newStatus = 'COMPLETED';
    }
  }

  return {
    ...match,
    status: newStatus,
    innings_1: isFirstInnings ? updatedInningsScore : match.innings_1,
    innings_2: isFirstInnings ? match.innings_2 : updatedInningsScore,
    recent_events: updatedRecentEvents,
  };
}

/**
 * Reapplies an array of pending events sequentially on top of a confirmed server match.
 */
export function projectMatchState(
  baseMatch: Match | null,
  pendingEvents: ScoringEventRequest[]
): Match | null {
  if (!baseMatch) return null;
  return pendingEvents.reduce<Match>(
    (current, event) => applyOptimisticEvent(current, event),
    baseMatch
  );
}
