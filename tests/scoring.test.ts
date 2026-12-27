import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDelivery,
  calculateRequiredRate,
  calculateRunRate,
  computeInitialCursor,
  computePredictionPoints,
  computeScorecard,
  formatOvers,
  getBucketForRuns,
} from '../src/shared/scoring.ts';
import { MATCH_SCRIPTS } from '../src/shared/scripts.ts';
import { BallRecord } from '../src/shared/types.ts';
import { checkLocalModeration } from '../src/shared/moderation.ts';
import { parseAskRuleBased } from '../src/shared/askParser.ts';

const [battingTeam, bowlingTeam] = MATCH_SCRIPTS[0].teams;

function ball(overrides: Partial<BallRecord> = {}): BallRecord {
  return {
    matchId: 'test', seq: 1, loop: 1, innings: 1, over: 1, ball: 1,
    legalBallInOver: 1, battingTeam: battingTeam.code, bowlingTeam: bowlingTeam.code,
    batter: battingTeam.players[0], nonStriker: battingTeam.players[1],
    bowler: bowlingTeam.players[7], runsBat: 0, extraType: 'none', runsExtra: 0,
    wicketType: 'none', playerOut: null, fielder: null, factsHash: 'test',
    timestamp: new Date().toISOString(),
    scoreAfter: {
      runs: 0, wickets: 0, legalBalls: 1, oversText: '0.1', runRate: 0,
      target: null, requiredRate: null, inningsComplete: false,
      matchComplete: false, resultText: null,
    },
    ...overrides,
  };
}

test('wides and no-balls add runs without using a legal ball', () => {
  const initial = {
    runs: 0, wickets: 0, legalBalls: 0, legalBallsInOver: 0,
    striker: battingTeam.players[0], nonStriker: battingTeam.players[1],
    nextBatterIndex: 2, inningsComplete: false, matchComplete: false,
    resultText: null, target: null,
  };
  for (const extraType of ['wide', 'no_ball'] as const) {
    const result = applyDelivery(initial, {
      runsBat: 0, extraType, runsExtra: 1, wicketType: 'none', playerOut: null,
    }, battingTeam, bowlingTeam, 1);
    assert.equal(result.scoreAfter.runs, 1);
    assert.equal(result.scoreAfter.legalBalls, 0);
  }
});

test('byes count in the team score but not the bowler figures', () => {
  const card = computeScorecard(1, [ball({ extraType: 'bye', runsExtra: 2 })], battingTeam, bowlingTeam);
  assert.equal(card.runs, 2);
  assert.equal(card.extras.byes, 2);
  assert.equal(card.bowlers[0].runs, 0);
});

test('run-outs are not credited to the bowler', () => {
  const card = computeScorecard(1, [ball({ wicketType: 'run_out', playerOut: battingTeam.players[0] })], battingTeam, bowlingTeam);
  assert.equal(card.wickets, 1);
  assert.equal(card.bowlers[0].wickets, 0);
});

test('run rate is zero before a legal ball and predictions award adjacent buckets', () => {
  assert.equal(calculateRunRate(12, 0), 0);
  assert.equal(computePredictionPoints('14-18', 19), 3);
  assert.equal(computePredictionPoints('14-18', 14), 10);
});

test('over formatting, required rate, and all prediction buckets cover their boundaries', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(17), '2.5');
  assert.equal(calculateRequiredRate(101, 51, 30), 3.33);
  assert.equal(calculateRequiredRate(100, 100, 30), 0);
  assert.equal(getBucketForRuns(0), '0-5');
  assert.equal(getBucketForRuns(5), '0-5');
  assert.equal(getBucketForRuns(6), '6-9');
  assert.equal(getBucketForRuns(9), '6-9');
  assert.equal(getBucketForRuns(10), '10-13');
  assert.equal(getBucketForRuns(13), '10-13');
  assert.equal(getBucketForRuns(14), '14-18');
  assert.equal(getBucketForRuns(18), '14-18');
  assert.equal(getBucketForRuns(19), '19+');
  assert.equal(computePredictionPoints('0-5', 10), 0);
  assert.equal(computePredictionPoints('0-5', 6), 3);
});

test('a wide adds its penalty and extra runs rotate strike correctly', () => {
  const initial = computeInitialCursor(battingTeam, null);
  const result = applyDelivery(initial, {
    runsBat: 0, extraType: 'wide', runsExtra: 2,
    wicketType: 'none', playerOut: null,
  }, battingTeam, bowlingTeam, 1);
  assert.equal(result.scoreAfter.runs, 2);
  assert.equal(result.scoreAfter.legalBalls, 0);
  assert.equal(result.nextCursor.striker, battingTeam.players[1]);
});

test('strike rotates on odd completed runs and swaps again after the sixth legal ball', () => {
  const cursor = {
    ...computeInitialCursor(battingTeam, null),
    legalBalls: 5,
    legalBallsInOver: 5,
  };
  const result = applyDelivery(cursor, {
    runsBat: 1, extraType: 'none', runsExtra: 0,
    wicketType: 'none', playerOut: null,
  }, battingTeam, bowlingTeam, 1);
  assert.equal(result.scoreAfter.oversText, '1.0');
  assert.equal(result.nextCursor.striker, battingTeam.players[0]);
  assert.equal(result.nextCursor.nonStriker, battingTeam.players[1]);
});

test('a chase ends as soon as the target is reached and an innings ends after 120 legal balls', () => {
  const chase = applyDelivery(computeInitialCursor(battingTeam, 10), {
    runsBat: 10, extraType: 'none', runsExtra: 0,
    wicketType: 'none', playerOut: null,
  }, battingTeam, bowlingTeam, 2);
  assert.equal(chase.scoreAfter.matchComplete, true);
  assert.match(chase.scoreAfter.resultText ?? '', /won by 10 wickets/);

  const finalBallCursor = {
    ...computeInitialCursor(battingTeam, null),
    legalBalls: 119,
    legalBallsInOver: 5,
  };
  const finalBall = applyDelivery(finalBallCursor, {
    runsBat: 0, extraType: 'none', runsExtra: 0,
    wicketType: 'none', playerOut: null,
  }, battingTeam, bowlingTeam, 1);
  assert.equal(finalBall.scoreAfter.legalBalls, 120);
  assert.equal(finalBall.scoreAfter.inningsComplete, true);
});

test('a six-dot over is a maiden and a no-ball is charged correctly', () => {
  const dots = Array.from({ length: 6 }, (_, index) => ball({
    seq: index + 1,
    ball: index + 1,
    legalBallInOver: index + 1,
  }));
  const maidenCard = computeScorecard(1, dots, battingTeam, bowlingTeam);
  assert.equal(maidenCard.bowlers[0].maidens, 1);

  const noBallCard = computeScorecard(1, [ball({
    extraType: 'no_ball', runsBat: 4, runsExtra: 1,
  })], battingTeam, bowlingTeam);
  assert.equal(noBallCard.extras.noBalls, 1);
  assert.equal(noBallCard.bowlers[0].runs, 5);
  assert.equal(noBallCard.batters[0].runs, 4);
});

test('Ask rules refuse forecasts and recognize supported score and player questions', () => {
  const players = [...battingTeam.players, ...bowlingTeam.players];
  assert.equal(parseAskRuleBased('What is the score?', players)?.intent, 'score');
  const batterQuery = parseAskRuleBased(`How many runs for ${battingTeam.players[0]}?`, players);
  assert.equal(batterQuery?.intent, 'batter_figures');
  assert.equal(batterQuery?.playerName, battingTeam.players[0]);
  assert.equal(parseAskRuleBased('Who will win this match?', players)?.intent, 'unsupported');
});

test('local moderation rejects symbol and spacing obfuscation but allows normal cricket chat', () => {
  assert.equal(checkLocalModeration('f.u.c.k').allowed, false);
  assert.equal(checkLocalModeration('b c').allowed, false);
  assert.equal(checkLocalModeration('What a shot, come on!').allowed, true);
});
