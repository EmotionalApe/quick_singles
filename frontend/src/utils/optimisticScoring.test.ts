import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  oversToLegalBalls,
  legalBallsToOvers,
  applyOptimisticEvent,
  projectMatchState,
} from './optimisticScoring.ts';
import type { Match, ScoringEventRequest } from '../types/match.ts';

const createBaseMatch = (): Match => ({
  match_id: 1,
  team_1: 'India',
  team_2: 'Australia',
  overs_per_innings: 5,
  current_innings: 1,
  status: 'INNINGS_1',
  scorer_active: true,
  viewer_role: 'SCORER',
  innings_1: {
    score: 0,
    wickets: 0,
    overs: '0.0',
  },
  innings_2: {
    score: 0,
    wickets: 0,
    overs: '0.0',
  },
  result: null,
  recent_events: [],
});

describe('optimisticScoring utils', () => {
  test('overs conversions work accurately', () => {
    assert.equal(oversToLegalBalls('0.0'), 0);
    assert.equal(oversToLegalBalls('0.5'), 5);
    assert.equal(oversToLegalBalls('1.0'), 6);
    assert.equal(oversToLegalBalls('3.4'), 22);

    assert.equal(legalBallsToOvers(0), '0.0');
    assert.equal(legalBallsToOvers(5), '0.5');
    assert.equal(legalBallsToOvers(6), '1.0');
    assert.equal(legalBallsToOvers(22), '3.4');
  });

  test('normal runs add runs and advance legal ball count', () => {
    const base = createBaseMatch();
    const event: ScoringEventRequest = { type: 'RUN', runs: 4, client_event_id: '1' };
    const result = applyOptimisticEvent(base, event);

    assert.equal(result.innings_1.score, 4);
    assert.equal(result.innings_1.wickets, 0);
    assert.equal(result.innings_1.overs, '0.1');
    assert.deepEqual(result.recent_events, ['4']);
  });

  test('wides add penalty runs and do not increment legal balls', () => {
    const base = createBaseMatch();
    const event: ScoringEventRequest = { type: 'WIDE', runs: 0, client_event_id: '1' };
    const result = applyOptimisticEvent(base, event);

    assert.equal(result.innings_1.score, 1);
    assert.equal(result.innings_1.wickets, 0);
    assert.equal(result.innings_1.overs, '0.0');
    assert.deepEqual(result.recent_events, ['WD']);
  });

  test('no-balls add penalty runs and bat runs and do not increment legal balls', () => {
    const base = createBaseMatch();
    const event: ScoringEventRequest = { type: 'NO_BALL', runs: 4, client_event_id: '1' };
    const result = applyOptimisticEvent(base, event);

    assert.equal(result.innings_1.score, 5); // 1 penalty + 4 bat runs
    assert.equal(result.innings_1.wickets, 0);
    assert.equal(result.innings_1.overs, '0.0');
    assert.deepEqual(result.recent_events, ['NB+4']);
  });

  test('wickets increment wickets and count legal ball', () => {
    const base = createBaseMatch();
    const event: ScoringEventRequest = { type: 'WICKET', runs: 0, client_event_id: '1' };
    const result = applyOptimisticEvent(base, event);

    assert.equal(result.innings_1.score, 0);
    assert.equal(result.innings_1.wickets, 1);
    assert.equal(result.innings_1.overs, '0.1');
    assert.deepEqual(result.recent_events, ['W']);
  });

  test('consecutive rapid events projection (projectMatchState)', () => {
    const base = createBaseMatch();
    const queue: ScoringEventRequest[] = [
      { type: 'RUN', runs: 4, client_event_id: 'e1' },
      { type: 'RUN', runs: 1, client_event_id: 'e2' },
      { type: 'WICKET', runs: 0, client_event_id: 'e3' },
      { type: 'WIDE', runs: 0, client_event_id: 'e4' },
      { type: 'RUN', runs: 6, client_event_id: 'e5' },
    ];

    const result = projectMatchState(base, queue)!;

    // 4 + 1 + 0 + 1 (wide) + 6 = 12 runs
    assert.equal(result.innings_1.score, 12);
    assert.equal(result.innings_1.wickets, 1);
    // Legal balls: 1 (run) + 1 (run) + 1 (wicket) + 0 (wide) + 1 (run) = 4 balls -> 0.4
    assert.equal(result.innings_1.overs, '0.4');
    assert.deepEqual(result.recent_events, ['4', '1', 'W', 'WD', '6']);
  });

  test('reaches innings break when overs are exhausted', () => {
    const base = createBaseMatch();
    base.overs_per_innings = 1; // 6 balls
    base.innings_1.overs = '0.5';

    const lastBall: ScoringEventRequest = { type: 'RUN', runs: 1, client_event_id: 'e6' };
    const result = applyOptimisticEvent(base, lastBall);

    assert.equal(result.innings_1.overs, '1.0');
    assert.equal(result.status, 'INNINGS_BREAK');
  });

  test('chase victory completes match optimistically in 2nd innings', () => {
    const base = createBaseMatch();
    base.current_innings = 2;
    base.status = 'INNINGS_2';
    base.innings_1.score = 50;
    base.innings_2.score = 48;
    base.innings_2.overs = '3.0';

    const winningShot: ScoringEventRequest = { type: 'RUN', runs: 4, client_event_id: 'win' };
    const result = applyOptimisticEvent(base, winningShot);

    assert.equal(result.innings_2.score, 52);
    assert.equal(result.status, 'COMPLETED');
  });
});
