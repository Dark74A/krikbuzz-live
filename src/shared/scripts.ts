import { ExtraType, TeamInfo, WicketType } from './types.ts';

export interface MatchScript {
  name: string;
  title: string;
  venue: string;
  seed: number;
  teams: [TeamInfo, TeamInfo];
}

export const MATCH_SCRIPTS: MatchScript[] = [
  {
    name: 'Coastal Classic',
    title: 'Mumbai Mariners vs Bengaluru Strikers',
    venue: 'Harbour Oval, Mumbai',
    seed: 202601,
    teams: [
      {
        code: 'MAR',
        name: 'Mumbai Mariners',
        shortName: 'Mariners',
        city: 'Mumbai',
        accentHex: '#0B6E4F',
        players: [
          'Aarav Kulkarni',
          'Rohan Deshmukh',
          'Vikramaditya Nair',
          'Kabir Mehta',
          'Devansh Joshi',
          'Siddharth Sawant',
          'Nikhil Bansal',
          'Pranav Gokhale',
          'Harshvardhan Rao',
          'Yashwant More',
          'Tanmay Shirke',
        ],
      },
      {
        code: 'STR',
        name: 'Bengaluru Strikers',
        shortName: 'Strikers',
        city: 'Bengaluru',
        accentHex: '#14213D',
        players: [
          'Karthik Shetty',
          'Dhruv Gowda',
          'Nandan Hegde',
          'Aditya Verma',
          'Ritesh Menon',
          'Surya Prakash',
          'Vivek Kulkarni',
          'Akash Bhat',
          'Chetan Rao',
          'Mohan Krishnan',
          'Varun Iyer',
        ],
      },
    ],
  },
  {
    name: 'Northern Derby',
    title: 'Delhi Capitals XI vs Jaipur Royals',
    venue: 'Aravalli Stadium, Jaipur',
    seed: 202602,
    teams: [
      {
        code: 'DLX',
        name: 'Delhi Capitals XI',
        shortName: 'Capitals XI',
        city: 'Delhi',
        accentHex: '#0B6E4F',
        players: [
          'Ishaan Malhotra',
          'Raghav Khanna',
          'Samarth Chopra',
          'Arjun Sehgal',
          'Kunal Tiwari',
          'Manav Kapoor',
          'Parth Tyagi',
          'Sahil Rana',
          'Anirudh Yadav',
          'Deepak Negi',
          'Tushar Sharma',
        ],
      },
      {
        code: 'JRY',
        name: 'Jaipur Royals',
        shortName: 'Royals',
        city: 'Jaipur',
        accentHex: '#B3202A',
        players: [
          'Devraj Singh',
          'Mayank Rathore',
          'Harshit Mathur',
          'Shubham Jain',
          'Gaurav Soni',
          'Abhishek Gehlot',
          'Nitin Choudhary',
          'Piyush Khandelwal',
          'Lokesh Tanwar',
          'Rajat Bishnoi',
          'Bhavesh Sharma',
        ],
      },
    ],
  },
  {
    name: 'Deccan Floodlight',
    title: 'Chennai Chargers vs Hyderabad Falcons',
    venue: 'Marina Ground, Chennai',
    seed: 202603,
    teams: [
      {
        code: 'CHG',
        name: 'Chennai Chargers',
        shortName: 'Chargers',
        city: 'Chennai',
        accentHex: '#E8A100',
        players: [
          'Sriram Natarajan',
          'Vishal Sundaram',
          'Balaji Subramanian',
          'Prashanth Pillai',
          'Arvind Krishnan',
          'Keshav Raman',
          'Nitin Venkatesh',
          'Sandeep Murugan',
          'Ashwin Balan',
          'Vignesh Kumar',
          'Harishankar Das',
        ],
      },
      {
        code: 'FLC',
        name: 'Hyderabad Falcons',
        shortName: 'Falcons',
        city: 'Hyderabad',
        accentHex: '#0B6E4F',
        players: [
          'Zain Siddiqui',
          'Teja Reddy',
          'Srinivas Goud',
          'Imran Mirza',
          'Kiran Varma',
          'Nikhil Naidu',
          'Farhan Qureshi',
          'Sujay Rao',
          'Venkat Prasad',
          'Tarun Reddy',
          'Sameer Ali',
        ],
      },
    ],
  },
];

// Deterministic mulberry32 PRNG so each script + loop produces a repeatable sequence
export interface SeededRng {
  (): number;
  getState(): number;
  setState(state: number): void;
}

export function createSeededRng(seed: number): SeededRng {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.getState = () => state >>> 0;
  next.setState = (nextState: number) => {
    state = nextState >>> 0;
  };
  return next;
}

export function pickBowlerForOver(bowlingTeam: TeamInfo, overNumber: number): string {
  // Rotate bowling attack realistically using indices 6..10 + 5 (all-rounder)
  const attack = [
    bowlingTeam.players[7],
    bowlingTeam.players[8],
    bowlingTeam.players[9],
    bowlingTeam.players[10],
    bowlingTeam.players[6],
    bowlingTeam.players[5],
  ];
  return attack[(overNumber - 1) % attack.length];
}

export interface GeneratedOutcome {
  runsBat: number;
  extraType: ExtraType;
  runsExtra: number;
  wicketType: WicketType;
  playerOut: string | null;
  fielder: string | null;
}

export function generateDeliveryOutcome(
  rng: () => number,
  overNumber: number,
  striker: string,
  nonStriker: string,
  bowlingTeam: TeamInfo
): GeneratedOutcome {
  const isPowerplay = overNumber <= 6;
  const isDeath = overNumber >= 16;

  const roll = rng();
  const fielder = bowlingTeam.players[Math.floor(rng() * 10)];

  // ~6% chance of extra delivery (wide / no_ball / bye / leg_bye)
  if (roll < 0.032) {
    const extraRuns = rng() < 0.14 ? 2 : 1;
    return {
      runsBat: 0,
      extraType: 'wide',
      runsExtra: extraRuns,
      wicketType: 'none',
      playerOut: null,
      fielder: null,
    };
  }
  if (roll < 0.044) {
    const batHit = rng() < 0.35 ? (rng() < 0.3 ? 4 : 1) : 0;
    return {
      runsBat: batHit,
      extraType: 'no_ball',
      runsExtra: 1,
      wicketType: 'none',
      playerOut: null,
      fielder: null,
    };
  }
  if (roll < 0.056) {
    const byes = rng() < 0.7 ? 1 : 2;
    return {
      runsBat: 0,
      extraType: rng() < 0.6 ? 'leg_bye' : 'bye',
      runsExtra: byes,
      wicketType: 'none',
      playerOut: null,
      fielder: null,
    };
  }

  // Wicket probability: slightly higher at the death
  const wicketProb = isDeath ? 0.072 : isPowerplay ? 0.05 : 0.044;
  if (roll < 0.056 + wicketProb) {
    const wtRoll = rng();
    let wicketType: WicketType = 'caught';
    let playerOut = striker;
    if (wtRoll < 0.48) wicketType = 'caught';
    else if (wtRoll < 0.72) wicketType = 'bowled';
    else if (wtRoll < 0.85) wicketType = 'lbw';
    else if (wtRoll < 0.93) {
      wicketType = 'run_out';
      playerOut = rng() < 0.35 ? nonStriker : striker;
    } else {
      wicketType = 'stumped';
    }
    return {
      runsBat: 0,
      extraType: 'none',
      runsExtra: 0,
      wicketType,
      playerOut,
      fielder:
        wicketType === 'caught' ||
        wicketType === 'run_out' ||
        wicketType === 'stumped'
          ? fielder
          : null,
    };
  }

  // Normal scoring distribution adjusted by match phase
  const r = rng();
  if (isDeath) {
    if (r < 0.24) return { runsBat: 0, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
    if (r < 0.56) return { runsBat: 1, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
    if (r < 0.70) return { runsBat: 2, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
    if (r < 0.86) return { runsBat: 4, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
    return { runsBat: 6, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
  }

  if (isPowerplay) {
    if (r < 0.32) return { runsBat: 0, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
    if (r < 0.62) return { runsBat: 1, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
    if (r < 0.72) return { runsBat: 2, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
    if (r < 0.90) return { runsBat: 4, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
    return { runsBat: 6, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
  }

  // Middle overs
  if (r < 0.30) return { runsBat: 0, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
  if (r < 0.72) return { runsBat: 1, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
  if (r < 0.82) return { runsBat: 2, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
  if (r < 0.84) return { runsBat: 3, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
  if (r < 0.95) return { runsBat: 4, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
  return { runsBat: 6, extraType: 'none', runsExtra: 0, wicketType: 'none', playerOut: null, fielder: null };
}
