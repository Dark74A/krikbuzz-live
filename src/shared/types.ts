export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export type ExtraType = 'none' | 'wide' | 'no_ball' | 'bye' | 'leg_bye';

export type WicketType =
  | 'none'
  | 'bowled'
  | 'caught'
  | 'lbw'
  | 'run_out'
  | 'stumped';

export interface TeamInfo {
  code: string;
  name: string;
  shortName: string;
  city: string;
  accentHex: string;
  players: string[];
}

export interface BallRecord {
  matchId: string;
  seq: number;
  loop: number;
  innings: 1 | 2;
  /** 1-indexed over number (1..20) */
  over: number;
  /** 1-indexed legal ball number within the over (or current slot for extra) */
  ball: number;
  /** Legal balls completed after this delivery inside the current over (0..6) */
  legalBallInOver: number;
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
  factsHash: string;
  commentary?: string;
  commentarySource?: 'llm' | 'template';
  timestamp: string;
  /** Snapshot of the score strictly after this delivery */
  scoreAfter: ScoreSnapshot;
  isForced?: boolean;
}

export interface ScoreSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  oversText: string; // e.g. "16.2"
  runRate: number;
  target: number | null;
  requiredRate: number | null;
  inningsComplete: boolean;
  matchComplete: boolean;
  resultText: string | null;
}

export interface MatchMeta {
  id: string;
  title: string;
  venue: string;
  status: 'live' | 'paused';
  scriptIndex: number;
  teams: [TeamInfo, TeamInfo];
  currentLoop: number;
  currentInnings: 1 | 2;
  currentOver: number; // 1-indexed active or upcoming over
  tickMs: number;
  paused: boolean;
  latestSeq: number;
  score: ScoreSnapshot;
  firstInningsScore: ScoreSnapshot | null;
  battingTeamCode: string;
  bowlingTeamCode: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  nextPredictOver: {
    loop: number;
    innings: 1 | 2;
    over: number;
    label: string;
  } | null;
}

export interface BatterRow {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  dismissal: string; // "not out", "b Rao", "c Patel b Rao", etc.
  isStriker: boolean;
  isNonStriker: boolean;
  didBat: boolean;
}

export interface BowlerRow {
  name: string;
  legalBalls: number;
  oversText: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
  isCurrent: boolean;
}

export interface FallOfWicket {
  wicketNumber: number;
  score: number;
  overText: string;
  batter: string;
  dismissal: string;
}

export interface InningsScorecard {
  innings: 1 | 2;
  battingTeam: TeamInfo;
  bowlingTeam: TeamInfo;
  runs: number;
  wickets: number;
  legalBalls: number;
  oversText: string;
  runRate: number;
  extras: {
    total: number;
    wides: number;
    noBalls: number;
    byes: number;
    legByes: number;
  };
  batters: BatterRow[];
  bowlers: BowlerRow[];
  fallOfWickets: FallOfWicket[];
  partnership: {
    runs: number;
    balls: number;
    batterA: string;
    batterARuns: number;
    batterB: string;
    batterBRuns: number;
  };
}

export interface MatchStatePayload {
  match: MatchMeta;
  recentBalls: BallRecord[];
  currentOverBalls: BallRecord[];
  scorecards: InningsScorecard[];
  leaderboard: LeaderboardPayload;
  chatMessages: ChatMessageRecord[];
  summaries: InningsSummary[];
  updatedAt: string;
}

export interface InningsSummary {
  matchId: string;
  loop: number;
  innings: 1 | 2;
  highlights: string[];
  text: string;
  createdAt: string;
}

export type PredictionBucket = '0-5' | '6-9' | '10-13' | '14-18' | '19+';

export const PREDICTION_BUCKETS: {
  id: PredictionBucket;
  label: string;
  min: number;
  max: number;
}[] = [
  { id: '0-5', label: '0–5', min: 0, max: 5 },
  { id: '6-9', label: '6–9', min: 6, max: 9 },
  { id: '10-13', label: '10–13', min: 10, max: 13 },
  { id: '14-18', label: '14–18', min: 14, max: 18 },
  { id: '19+', label: '19+', min: 19, max: 999 },
];

export interface PredictionRecord {
  id: string;
  userId: string;
  userName: string;
  matchId: string;
  loop: number;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  points: number | null;
  status: 'pending' | 'scored' | 'void';
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  userName: string;
  points: number;
  exactHits: number;
  nearHits: number;
  predictions: number;
}

export interface LeaderboardPayload {
  entries: LeaderboardEntry[];
  yourRank: LeaderboardEntry | null;
}

export interface ChatMessageRecord {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export type AskIntent =
  | 'score'
  | 'run_rate'
  | 'top_scorer'
  | 'batter_figures'
  | 'bowler_figures'
  | 'wickets'
  | 'boundaries'
  | 'partnership'
  | 'last_over'
  | 'target'
  | 'required_rate'
  | 'unsupported';

export interface AskResult {
  intent: AskIntent;
  answer: string;
  source: 'rules' | 'llm_routed' | 'refusal';
  playerName?: string;
}

export type SimulateAction =
  | 'force_wicket'
  | 'force_six'
  | 'force_four'
  | 'new_loop'
  | 'toggle_pause';

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

export type WsMessage =
  | { type: 'ball'; matchId: string; ball: BallRecord; match: MatchMeta; scorecards?: InningsScorecard[] }
  | {
      type: 'commentary';
      matchId: string;
      seq: number;
      text: string;
      source: 'llm' | 'template';
    }
  | { type: 'chat'; matchId: string; message: ChatMessageRecord }
  | { type: 'summary'; matchId: string; summary: InningsSummary }
  | {
      type: 'prediction_result';
      matchId: string;
      results: PredictionRecord[];
      loop: number;
      innings: 1 | 2;
      over: number;
      actualRuns: number;
    }
  | { type: 'leaderboard'; matchId: string; leaderboard: LeaderboardPayload }
  | { type: 'match_meta'; matchId: string; match: MatchMeta };
