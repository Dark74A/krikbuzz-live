import { computeOverRuns } from './scoring.ts';
import {
  AskIntent,
  BallRecord,
  InningsScorecard,
  MatchMeta,
} from './types.ts';

export const SUPPORTED_ASK_TOPICS =
  'score, run rate, top scorer, batter figures, bowler figures, wickets, boundaries, partnership, last over, target, and required rate';

export interface ParsedAskQuery {
  intent: AskIntent;
  playerName?: string;
}

function findMatchingPlayer(
  questionLower: string,
  players: string[]
): string | undefined {
  // Exact full name match first
  for (const p of players) {
    if (questionLower.includes(p.toLowerCase())) return p;
  }
  // Last name or first name match (>= 3 chars)
  for (const p of players) {
    const parts = p.toLowerCase().split(' ');
    for (const part of parts) {
      if (part.length >= 3) {
        const rx = new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (rx.test(questionLower)) return p;
      }
    }
  }
  return undefined;
}

export function parseAskRuleBased(
  question: string,
  allPlayers: string[]
): ParsedAskQuery | null {
  const q = question.toLowerCase().trim();
  if (!q) return { intent: 'unsupported' };

  // Refuse forecasts, opinions, past seasons explicitly
  if (
    /\b(who will win|predict|forecast|best ever|goat|history|last season|next year|202[0-5]|world cup|opinion|should they|better player|odds|win probability)\b/.test(
      q
    )
  ) {
    return { intent: 'unsupported' };
  }

  const matchedPlayer = findMatchingPlayer(q, allPlayers);

  if (/\b(required rate|rrr|run rate needed|runs needed)\b/.test(q)) {
    return { intent: 'required_rate' };
  }
  if (/\btarget\b|\bchasing\b|\bneed to win\b/.test(q)) {
    return { intent: 'target' };
  }
  if (/\bpartnership\b|\bstand\b/.test(q)) {
    return { intent: 'partnership' };
  }
  if (/\blast over\b|\bprevious over\b|\brecent over\b/.test(q)) {
    return { intent: 'last_over' };
  }
  if (/\btop scorer\b|\bhighest scorer\b|\bmost runs\b|\bleading scorer\b/.test(q)) {
    return { intent: 'top_scorer' };
  }
  if (/\bboundar(y|ies)\b|\bfours\b|\bsixes\b|\b4s\b|\b6s\b/.test(q)) {
    return { intent: 'boundaries' };
  }
  if (/\b(run rate|crr|scoring rate)\b/.test(q)) {
    return { intent: 'run_rate' };
  }
  if (/\bwickets?\b/.test(q) && !matchedPlayer) {
    return { intent: 'wickets' };
  }
  if (/\b(score|total|how many runs)\b/.test(q) && !matchedPlayer) {
    return { intent: 'score' };
  }
  if (matchedPlayer) {
    if (/\b(bowl|bowling|wicket|economy|figure|over|spell)\b/.test(q)) {
      return { intent: 'bowler_figures', playerName: matchedPlayer };
    }
    return { intent: 'batter_figures', playerName: matchedPlayer };
  }

  return null;
}

/**
 * Computes an exact answer strictly from authoritative server data.
 * No numbers are ever written by an LLM.
 */
export function buildAskAnswer(
  intent: AskIntent,
  playerName: string | undefined,
  match: MatchMeta,
  scorecards: InningsScorecard[],
  loopBalls: BallRecord[]
): string {
  const activeCard =
    scorecards.find((s) => s.innings === match.currentInnings) ??
    scorecards[scorecards.length - 1];

  if (!activeCard) {
    return 'Waiting for the first ball of the match before answering.';
  }

  switch (intent) {
    case 'score': {
      const base = `${activeCard.battingTeam.name} are ${activeCard.runs}/${activeCard.wickets} after ${activeCard.oversText} overs (RR ${activeCard.runRate.toFixed(2)}).`;
      if (match.score.target !== null) {
        const need = Math.max(0, match.score.target - activeCard.runs);
        return `${base} Chasing ${match.score.target}, needing ${need} more run${need === 1 ? '' : 's'}.`;
      }
      return base;
    }

    case 'run_rate':
      return `The current run rate for ${activeCard.battingTeam.name} is ${activeCard.runRate.toFixed(2)} runs per over (${activeCard.runs} in ${activeCard.oversText} overs).`;

    case 'top_scorer': {
      const batters = activeCard.batters
        .filter((b) => b.didBat)
        .sort((a, b) => b.runs - a.runs || a.balls - b.balls);
      const top = batters[0];
      if (!top) return 'No batters have scored yet in this innings.';
      return `${top.name} is the top scorer with ${top.runs} off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes, SR ${top.strikeRate.toFixed(1)}).`;
    }

    case 'batter_figures': {
      if (!playerName) {
        return `Please name a batter from the current match. You can ask about: ${SUPPORTED_ASK_TOPICS}.`;
      }
      for (const sc of [...scorecards].reverse()) {
        const row = sc.batters.find(
          (b) => b.name.toLowerCase() === playerName.toLowerCase()
        );
        if (row && row.didBat) {
          return `${row.name} (${sc.battingTeam.shortName}): ${row.runs} runs off ${row.balls} balls (${row.fours} fours, ${row.sixes} sixes, SR ${row.strikeRate.toFixed(1)}), ${row.dismissal}.`;
        }
      }
      return `${playerName} has not batted yet in this match.`;
    }

    case 'bowler_figures': {
      if (!playerName) {
        return `Please name a bowler from the current match. You can ask about: ${SUPPORTED_ASK_TOPICS}.`;
      }
      for (const sc of [...scorecards].reverse()) {
        const row = sc.bowlers.find(
          (b) => b.name.toLowerCase() === playerName.toLowerCase()
        );
        if (row) {
          return `${row.name} (${sc.bowlingTeam.shortName}): ${row.wickets}/${row.runs} in ${row.oversText} overs (economy ${row.economy.toFixed(2)}, ${row.maidens} maiden${row.maidens === 1 ? '' : 's'}).`;
        }
      }
      return `${playerName} has not bowled yet in this match.`;
    }

    case 'wickets': {
      const topBowler = [...activeCard.bowlers].sort(
        (a, b) => b.wickets - a.wickets || a.runs - b.runs
      )[0];
      if (!topBowler || activeCard.wickets === 0) {
        return `${activeCard.bowlingTeam.name} have taken 0 wickets so far in this innings.`;
      }
      return `${activeCard.wickets} wicket${activeCard.wickets === 1 ? '' : 's'} have fallen this innings. ${topBowler.name} leads with ${topBowler.wickets}/${topBowler.runs} in ${topBowler.oversText} overs.`;
    }

    case 'boundaries': {
      const fours = activeCard.batters.reduce((sum, b) => sum + b.fours, 0);
      const sixes = activeCard.batters.reduce((sum, b) => sum + b.sixes, 0);
      return `${activeCard.battingTeam.name} have hit ${fours} four${fours === 1 ? '' : 's'} and ${sixes} six${sixes === 1 ? '' : 'es'} (${fours + sixes} total boundaries) in this innings.`;
    }

    case 'partnership': {
      const p = activeCard.partnership;
      return `The current partnership between ${p.batterA} (${p.batterARuns}) and ${p.batterB} (${p.batterBRuns}) is worth ${p.runs} run${p.runs === 1 ? '' : 's'} from ${p.balls} ball${p.balls === 1 ? '' : 's'}.`;
    }

    case 'last_over': {
      const innBalls = loopBalls.filter(
        (b) => b.innings === match.currentInnings
      );
      if (innBalls.length === 0) {
        return 'No deliveries have been bowled in this innings yet.';
      }
      const latestOver = Math.max(...innBalls.map((b) => b.over));
      const completedOver = innBalls.filter((b) => b.over === latestOver - 1);
      const targetOver =
        completedOver.length > 0 ? latestOver - 1 : latestOver;
      const ovBalls = innBalls.filter((b) => b.over === targetOver);
      const runs = computeOverRuns(ovBalls);
      const wickets = ovBalls.filter((b) => b.wicketType !== 'none').length;
      const bowler = ovBalls[0]?.bowler ?? 'the bowler';
      return `Over ${targetOver} (${bowler}) yielded ${runs} run${runs === 1 ? '' : 's'} and ${wickets} wicket${wickets === 1 ? '' : 's'}.`;
    }

    case 'target': {
      if (match.score.target === null) {
        return `This is the first innings, so no target has been set yet. ${activeCard.battingTeam.name} are ${activeCard.runs}/${activeCard.wickets} in ${activeCard.oversText} overs.`;
      }
      const need = Math.max(0, match.score.target - activeCard.runs);
      const ballsLeft = Math.max(0, 120 - activeCard.legalBalls);
      return `The target is ${match.score.target}. ${activeCard.battingTeam.name} need ${need} run${need === 1 ? '' : 's'} from ${ballsLeft} ball${ballsLeft === 1 ? '' : 's'}.`;
    }

    case 'required_rate': {
      if (match.score.target === null || match.score.requiredRate === null) {
        return `There is no required run rate in the first innings. Current run rate is ${activeCard.runRate.toFixed(2)}.`;
      }
      const need = Math.max(0, match.score.target - activeCard.runs);
      const ballsLeft = Math.max(0, 120 - activeCard.legalBalls);
      return `Required run rate is ${match.score.requiredRate.toFixed(2)} (${need} run${need === 1 ? '' : 's'} needed from ${ballsLeft} ball${ballsLeft === 1 ? '' : 's'}).`;
    }

    default:
      return `I can only answer factual questions about the current match: ${SUPPORTED_ASK_TOPICS}.`;
  }
}
