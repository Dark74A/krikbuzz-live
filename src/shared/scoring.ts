import {
  BallRecord,
  BatterRow,
  BowlerRow,
  ExtraType,
  FallOfWicket,
  InningsScorecard,
  PREDICTION_BUCKETS,
  PredictionBucket,
  ScoreSnapshot,
  TeamInfo,
  WicketType,
} from './types.ts';

export const TOTAL_OVERS = 20;
export const MAX_WICKETS = 10;

export interface RawDelivery {
  matchId: string;
  seq: number;
  loop: number;
  innings: 1 | 2;
  over: number;
  ball: number;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;
  extraType: ExtraType;
  runsExtra: number;
  wicketType: WicketType;
  playerOut: string | null;
  fielder: string | null;
  isForced?: boolean;
}

export function isLegalDelivery(extraType: ExtraType): boolean {
  return extraType !== 'wide' && extraType !== 'no_ball';
}

export function isBowlerWicket(wicketType: WicketType): boolean {
  return (
    wicketType !== 'none' && wicketType !== 'run_out'
  );
}

export function totalRunsOnBall(ball: {
  runsBat: number;
  runsExtra: number;
}): number {
  return ball.runsBat + ball.runsExtra;
}

export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function calculateRequiredRate(
  target: number | null,
  runs: number,
  legalBalls: number
): number | null {
  if (target === null) return null;
  const remainingRuns = target - runs;
  if (remainingRuns <= 0) return 0;
  const remainingBalls = TOTAL_OVERS * 6 - legalBalls;
  if (remainingBalls <= 0) return 0;
  return Number(((remainingRuns * 6) / remainingBalls).toFixed(2));
}

export function formatBallBadge(ball: {
  runsBat: number;
  extraType: ExtraType;
  runsExtra: number;
  wicketType: WicketType;
}): string {
  if (ball.wicketType !== 'none') {
    const runs = ball.runsBat + ball.runsExtra;
    if (ball.extraType === 'wide') return runs > 1 ? `W+${runs - 1}wd` : 'W+wd';
    if (ball.extraType === 'no_ball') return 'W+nb';
    return ball.runsBat > 0 ? `W+${ball.runsBat}` : 'W';
  }
  if (ball.extraType === 'wide') {
    return ball.runsExtra > 1 ? `${ball.runsExtra}Wd` : 'Wd';
  }
  if (ball.extraType === 'no_ball') {
    const total = ball.runsBat + ball.runsExtra;
    return total > 1 ? `${total}Nb` : 'Nb';
  }
  if (ball.extraType === 'bye') {
    return `${ball.runsExtra}B`;
  }
  if (ball.extraType === 'leg_bye') {
    return `${ball.runsExtra}Lb`;
  }
  return String(ball.runsBat);
}

export function buildFactsHash(ball: {
  innings: 1 | 2;
  over: number;
  ball: number;
  batter: string;
  bowler: string;
  runsBat: number;
  extraType: ExtraType;
  runsExtra: number;
  wicketType: WicketType;
  playerOut: string | null;
}): string {
  const key = [
    ball.innings,
    ball.over,
    ball.ball,
    ball.batter,
    ball.bowler,
    ball.runsBat,
    ball.extraType,
    ball.runsExtra,
    ball.wicketType,
    ball.playerOut ?? '',
  ].join('|');
  // Deterministic 32-bit FNV-1a hex hash usable identically in Node & browser
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export interface ReplayCursor {
  runs: number;
  wickets: number;
  legalBalls: number;
  legalBallsInOver: number;
  striker: string;
  nonStriker: string;
  nextBatterIndex: number;
  inningsComplete: boolean;
  matchComplete: boolean;
  resultText: string | null;
  target: number | null;
}

export function computeInitialCursor(
  battingTeam: TeamInfo,
  target: number | null
): ReplayCursor {
  return {
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    legalBallsInOver: 0,
    striker: battingTeam.players[0],
    nonStriker: battingTeam.players[1],
    nextBatterIndex: 2,
    inningsComplete: false,
    matchComplete: false,
    resultText: null,
    target,
  };
}

/**
 * Pure single-ball transition rule.
 * Used both by the simulator and to replay stored deliveries cleanly.
 */
export function applyDelivery(
  cursor: ReplayCursor,
  delivery: {
    runsBat: number;
    extraType: ExtraType;
    runsExtra: number;
    wicketType: WicketType;
    playerOut: string | null;
  },
  battingTeam: TeamInfo,
  bowlingTeam: TeamInfo,
  innings: 1 | 2
): { nextCursor: ReplayCursor; scoreAfter: ScoreSnapshot } {
  const legal = isLegalDelivery(delivery.extraType);
  const ballRuns = delivery.runsBat + delivery.runsExtra;
  const newRuns = cursor.runs + ballRuns;
  const newLegalBalls = cursor.legalBalls + (legal ? 1 : 0);
  const newWickets = cursor.wickets + (delivery.wicketType !== 'none' ? 1 : 0);

  let striker = cursor.striker;
  let nonStriker = cursor.nonStriker;
  let nextBatterIndex = cursor.nextBatterIndex;

  // Determine runs physically run between wickets for strike rotation
  let runsForRotation = 0;
  if (delivery.extraType === 'none') {
    runsForRotation = delivery.runsBat;
  } else if (delivery.extraType === 'bye' || delivery.extraType === 'leg_bye') {
    runsForRotation = delivery.runsExtra;
  } else if (delivery.extraType === 'wide') {
    // Additional runs beyond the 1 wide penalty rotate strike
    runsForRotation = Math.max(0, delivery.runsExtra - 1);
  } else if (delivery.extraType === 'no_ball') {
    runsForRotation = delivery.runsBat;
  }

  // Rotate strike on odd runs run
  if (runsForRotation % 2 === 1) {
    const tmp = striker;
    striker = nonStriker;
    nonStriker = tmp;
  }

  // Replace dismissed batter if innings continues with wickets remaining
  if (delivery.wicketType !== 'none' && newWickets < MAX_WICKETS) {
    const incoming =
      battingTeam.players[nextBatterIndex] ??
      `Batter ${nextBatterIndex + 1}`;
    nextBatterIndex += 1;
    if (delivery.playerOut === nonStriker) {
      nonStriker = incoming;
    } else {
      striker = incoming;
    }
  }

  const legalBallsInOver = legal
    ? (cursor.legalBallsInOver + 1) % 6
    : cursor.legalBallsInOver;

  // End of over strike swap (when a legal 6th ball finishes the over)
  const overJustEnded = legal && (cursor.legalBallsInOver + 1) === 6;
  if (overJustEnded) {
    const tmp = striker;
    striker = nonStriker;
    nonStriker = tmp;
  }

  const passedTarget =
    innings === 2 && cursor.target !== null && newRuns >= cursor.target;
  const allOut = newWickets >= MAX_WICKETS;
  const oversFinished = newLegalBalls >= TOTAL_OVERS * 6;

  const inningsComplete = passedTarget || allOut || oversFinished;
  const matchComplete = innings === 2 && inningsComplete;

  let resultText: string | null = null;
  if (matchComplete && cursor.target !== null) {
    const firstInningsRuns = cursor.target - 1;
    if (newRuns >= cursor.target) {
      const wicketsLeft = MAX_WICKETS - newWickets;
      resultText = `${battingTeam.shortName} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
    } else if (newRuns === firstInningsRuns) {
      resultText = 'Match tied';
    } else {
      const margin = firstInningsRuns - newRuns;
      resultText = `${bowlingTeam.shortName} won by ${margin} run${margin === 1 ? '' : 's'}`;
    }
  }

  const scoreAfter: ScoreSnapshot = {
    runs: newRuns,
    wickets: newWickets,
    legalBalls: newLegalBalls,
    oversText: formatOvers(newLegalBalls),
    runRate: calculateRunRate(newRuns, newLegalBalls),
    target: cursor.target,
    requiredRate: calculateRequiredRate(cursor.target, newRuns, newLegalBalls),
    inningsComplete,
    matchComplete,
    resultText,
  };

  return {
    nextCursor: {
      runs: newRuns,
      wickets: newWickets,
      legalBalls: newLegalBalls,
      legalBallsInOver,
      striker,
      nonStriker,
      nextBatterIndex,
      inningsComplete,
      matchComplete,
      resultText,
      target: cursor.target,
    },
    scoreAfter,
  };
}

export function getBucketIndex(bucket: PredictionBucket): number {
  return PREDICTION_BUCKETS.findIndex((b) => b.id === bucket);
}

export function getBucketForRuns(runs: number): PredictionBucket {
  for (const b of PREDICTION_BUCKETS) {
    if (runs >= b.min && runs <= b.max) {
      return b.id;
    }
  }
  return '19+';
}

/**
 * 10 points for exact bucket, 3 points for either neighbouring bucket, 0 otherwise.
 */
export function computePredictionPoints(
  predicted: PredictionBucket,
  actualRuns: number
): number {
  const actualBucket = getBucketForRuns(actualRuns);
  const diff = Math.abs(
    getBucketIndex(predicted) - getBucketIndex(actualBucket)
  );
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export function computeOverRuns(ballsInOver: BallRecord[]): number {
  return ballsInOver.reduce((acc, b) => acc + b.runsBat + b.runsExtra, 0);
}

export function formatDismissal(
  wicketType: WicketType,
  bowler: string,
  fielder: string | null
): string {
  const bowlerLast = bowler.split(' ').slice(-1)[0];
  const fielderLast = fielder ? fielder.split(' ').slice(-1)[0] : '';
  switch (wicketType) {
    case 'bowled':
      return `b ${bowlerLast}`;
    case 'caught':
      return fielderLast ? `c ${fielderLast} b ${bowlerLast}` : `c&b ${bowlerLast}`;
    case 'lbw':
      return `lbw b ${bowlerLast}`;
    case 'stumped':
      return fielderLast ? `st ${fielderLast} b ${bowlerLast}` : `st b ${bowlerLast}`;
    case 'run_out':
      return fielderLast ? `run out (${fielderLast})` : 'run out';
    default:
      return 'not out';
  }
}

export function computeScorecard(
  innings: 1 | 2,
  balls: BallRecord[],
  battingTeam: TeamInfo,
  bowlingTeam: TeamInfo,
  activeStriker?: string,
  activeNonStriker?: string,
  activeBowler?: string
): InningsScorecard {
  const innBalls = balls.filter((b) => b.innings === innings);

  const batterStats = new Map<
    string,
    {
      runs: number;
      balls: number;
      fours: number;
      sixes: number;
      dismissal: string;
      didBat: boolean;
      order: number;
    }
  >();

  let nextOrder = 0;
  const ensureBatter = (name: string) => {
    let entry = batterStats.get(name);
    if (!entry) {
      entry = {
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        dismissal: 'not out',
        didBat: false,
        order: nextOrder++,
      };
      batterStats.set(name, entry);
    }
    return entry;
  };

  // Seed openers if innings has no balls yet
  if (innBalls.length === 0) {
    ensureBatter(battingTeam.players[0]).didBat = true;
    ensureBatter(battingTeam.players[1]).didBat = true;
  }

  const bowlerStats = new Map<
    string,
    {
      legalBalls: number;
      runs: number;
      wickets: number;
      wides: number;
      noBalls: number;
      maidens: number;
      order: number;
    }
  >();
  let nextBowlerOrder = 0;
  const ensureBowler = (name: string) => {
    let entry = bowlerStats.get(name);
    if (!entry) {
      entry = {
        legalBalls: 0,
        runs: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
        maidens: 0,
        order: nextBowlerOrder++,
      };
      bowlerStats.set(name, entry);
    }
    return entry;
  };

  const extras = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  const fallOfWickets: FallOfWicket[] = [];
  const overRunsByBowler = new Map<string, { bowler: string; runs: number; legal: number }>();

  let totalRuns = 0;
  let totalWickets = 0;
  let totalLegalBalls = 0;

  // Partnership tracking
  let pRuns = 0;
  let pBalls = 0;
  let pRunsMap: Record<string, number> = {};

  for (const b of innBalls) {
    const legal = isLegalDelivery(b.extraType);
    const striker = ensureBatter(b.batter);
    const nonStriker = ensureBatter(b.nonStriker);
    striker.didBat = true;
    nonStriker.didBat = true;

    const bowler = ensureBowler(b.bowler);

    totalRuns += b.runsBat + b.runsExtra;
    if (legal) {
      totalLegalBalls += 1;
      bowler.legalBalls += 1;
    }

    // Batter runs & balls faced
    if (b.extraType !== 'wide') {
      striker.balls += 1;
    }
    striker.runs += b.runsBat;
    if (b.runsBat === 4) striker.fours += 1;
    if (b.runsBat === 6) striker.sixes += 1;

    // Extras & bowler runs charged (byes/leg byes NOT charged to bowler)
    extras.total += b.runsExtra;
    if (b.extraType === 'wide') {
      extras.wides += b.runsExtra;
      bowler.wides += b.runsExtra;
      bowler.runs += b.runsExtra;
    } else if (b.extraType === 'no_ball') {
      extras.noBalls += b.runsExtra;
      bowler.noBalls += 1;
      bowler.runs += b.runsBat + b.runsExtra;
    } else if (b.extraType === 'bye') {
      extras.byes += b.runsExtra;
    } else if (b.extraType === 'leg_bye') {
      extras.legByes += b.runsExtra;
    } else {
      bowler.runs += b.runsBat;
    }

    // Track maidens per over
    const overKey = `${b.over}`;
    const ovTracker = overRunsByBowler.get(overKey) ?? {
      bowler: b.bowler,
      runs: 0,
      legal: 0,
    };
    if (b.extraType === 'none' || b.extraType === 'wide' || b.extraType === 'no_ball') {
      ovTracker.runs += b.runsBat + b.runsExtra;
    }
    if (legal) ovTracker.legal += 1;
    overRunsByBowler.set(overKey, ovTracker);

    // Partnership update
    pRuns += b.runsBat + b.runsExtra;
    if (legal) pBalls += 1;
    pRunsMap[b.batter] = (pRunsMap[b.batter] ?? 0) + b.runsBat;

    // Wicket handling
    if (b.wicketType !== 'none') {
      totalWickets += 1;
      const outName = b.playerOut ?? b.batter;
      const outEntry = ensureBatter(outName);
      outEntry.didBat = true;
      const dismissalText = formatDismissal(b.wicketType, b.bowler, b.fielder);
      outEntry.dismissal = dismissalText;
      if (isBowlerWicket(b.wicketType)) {
        bowler.wickets += 1;
      }
      fallOfWickets.push({
        wicketNumber: totalWickets,
        score: totalRuns,
        overText: formatOvers(totalLegalBalls),
        batter: outName,
        dismissal: dismissalText,
      });
      pRuns = 0;
      pBalls = 0;
      pRunsMap = {};
    }
  }

  // Count maidens
  for (const ov of overRunsByBowler.values()) {
    if (ov.legal === 6 && ov.runs === 0) {
      const bw = bowlerStats.get(ov.bowler);
      if (bw) bw.maidens += 1;
    }
  }

  const batters: BatterRow[] = Array.from(batterStats.entries())
    .sort((a, b) => a[1].order - b[1].order)
    .map(([name, st]) => ({
      name,
      runs: st.runs,
      balls: st.balls,
      fours: st.fours,
      sixes: st.sixes,
      strikeRate:
        st.balls > 0 ? Number(((st.runs * 100) / st.balls).toFixed(1)) : 0,
      dismissal: st.dismissal,
      isStriker: name === activeStriker && st.dismissal === 'not out',
      isNonStriker: name === activeNonStriker && st.dismissal === 'not out',
      didBat: st.didBat,
    }));

  // Include remaining players who haven't batted
  for (const name of battingTeam.players) {
    if (!batterStats.has(name)) {
      batters.push({
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        dismissal: 'yet to bat',
        isStriker: false,
        isNonStriker: false,
        didBat: false,
      });
    }
  }

  const bowlers: BowlerRow[] = Array.from(bowlerStats.entries())
    .sort((a, b) => a[1].order - b[1].order)
    .map(([name, st]) => ({
      name,
      legalBalls: st.legalBalls,
      oversText: formatOvers(st.legalBalls),
      maidens: st.maidens,
      runs: st.runs,
      wickets: st.wickets,
      economy:
        st.legalBalls > 0
          ? Number(((st.runs * 6) / st.legalBalls).toFixed(2))
          : 0,
      wides: st.wides,
      noBalls: st.noBalls,
      isCurrent: name === activeBowler,
    }));

  const batterA = activeStriker ?? battingTeam.players[0];
  const batterB = activeNonStriker ?? battingTeam.players[1];

  return {
    innings,
    battingTeam,
    bowlingTeam,
    runs: totalRuns,
    wickets: totalWickets,
    legalBalls: totalLegalBalls,
    oversText: formatOvers(totalLegalBalls),
    runRate: calculateRunRate(totalRuns, totalLegalBalls),
    extras,
    batters,
    bowlers,
    fallOfWickets,
    partnership: {
      runs: pRuns,
      balls: pBalls,
      batterA,
      batterARuns: pRunsMap[batterA] ?? 0,
      batterB,
      batterBRuns: pRunsMap[batterB] ?? 0,
    },
  };
}

export function buildTemplateCommentary(ball: {
  batter: string;
  bowler: string;
  runsBat: number;
  extraType: ExtraType;
  runsExtra: number;
  wicketType: WicketType;
  playerOut: string | null;
  fielder: string | null;
  over: number;
  ball: number;
}): string {
  const bat = ball.batter.split(' ').slice(-1)[0];
  const bowl = ball.bowler.split(' ').slice(-1)[0];
  const fld = ball.fielder ? ball.fielder.split(' ').slice(-1)[0] : '';

  if (ball.wicketType !== 'none') {
    const out = (ball.playerOut ?? ball.batter).split(' ').slice(-1)[0];
    if (ball.wicketType === 'bowled') {
      return `OUT! ${bowl} beats ${out} and crashes into the stumps.`;
    }
    if (ball.wicketType === 'caught') {
      return fld
        ? `OUT! ${out} holes out to ${fld} off ${bowl}.`
        : `OUT! Caught and bowled by ${bowl}, ${out} walks back.`;
    }
    if (ball.wicketType === 'lbw') {
      return `OUT! Trapped in front, ${bowl} pins ${out} lbw.`;
    }
    if (ball.wicketType === 'stumped') {
      return `OUT! Quick glovework${fld ? ` from ${fld}` : ''} off ${bowl} sends ${out} back.`;
    }
    return `OUT! Run out! ${out} falls short${fld ? ` after a sharp throw by ${fld}` : ''}.`;
  }

  if (ball.extraType === 'wide') {
    return ball.runsExtra > 1
      ? `${ball.runsExtra} wides! ${bowl} strays down the leg side and they pinch an extra run.`
      : `Wide ball, ${bowl} pushes it past the guideline outside off.`;
  }
  if (ball.extraType === 'no_ball') {
    return ball.runsBat > 0
      ? `No ball and ${bat} puts it away for ${ball.runsBat}! Extra delivery coming up.`
      : `No ball from ${bowl}, overstepping the popping crease.`;
  }
  if (ball.extraType === 'bye') {
    return `${ball.runsExtra} bye${ball.runsExtra > 1 ? 's' : ''}, beats both ${bat} and the keeper.`;
  }
  if (ball.extraType === 'leg_bye') {
    return `${ball.runsExtra} leg bye${ball.runsExtra > 1 ? 's' : ''} deflected off the pad of ${bat}.`;
  }

  switch (ball.runsBat) {
    case 0:
      return `${bowl} hits a tight length and ${bat} defends solidly for no run.`;
    case 1:
      return `${bat} works it into the gap and rotates the strike for a single.`;
    case 2:
      return `Well placed by ${bat}, they push hard and come back for two.`;
    case 3:
      return `Timed cleanly into the deep by ${bat}, three runs taken.`;
    case 4:
      return `FOUR! ${bat} threads the infield off ${bowl} and races to the rope.`;
    case 6:
      return `SIX! ${bat} gets underneath ${bowl} and launches it clean over the boundary.`;
    default:
      return `${bat} takes ${ball.runsBat} off ${bowl}.`;
  }
}
