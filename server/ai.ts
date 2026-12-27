import { GoogleGenAI } from '@google/genai';
import { AskIntent, BallRecord, InningsSummary } from '../src/shared/types.ts';
import { buildTemplateCommentary } from '../src/shared/scoring.ts';
import { redis } from './redis.ts';

let cachedClient: GoogleGenAI | null = null;
let lastKey: string | undefined;
const localAiCalls = new Map<string, number>();
const DEFAULT_DAILY_AI_CALL_LIMIT = 100;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-helium';

async function reserveAiCall(): Promise<boolean> {
  const limit = Number.parseInt(process.env.AI_DAILY_CALL_LIMIT ?? '', 10) || DEFAULT_DAILY_AI_CALL_LIMIT;
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (redis) {
    try {
      if (redis.status === 'wait') await redis.connect();
      const key = `ai:calls:${day}`;
      const count = await redis.incr(key);
      if (count === 1) {
        const nextDay = new Date(`${day}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000;
        await redis.expire(key, Math.ceil((nextDay - now.getTime()) / 1000) + 60);
      }
      return count <= limit;
    } catch {
      return false;
    }
  }
  const count = (localAiCalls.get(day) ?? 0) + 1;
  localAiCalls.set(day, count);
  return count <= limit;
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!cachedClient || lastKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    lastKey = apiKey;
  }
  return cachedClient;
}

const VALID_INTENTS: AskIntent[] = [
  'score',
  'run_rate',
  'top_scorer',
  'batter_figures',
  'bowler_figures',
  'wickets',
  'boundaries',
  'partnership',
  'last_over',
  'target',
  'required_rate',
  'unsupported',
];

// Guard against hallucinated numbers not present in the source facts
function hasUnexpectedNumbers(text: string, allowedText: string): boolean {
  const allowedNums = new Set(allowedText.match(/\d+/g) ?? []);
  const outputNums = text.match(/\d+/g) ?? [];
  for (const num of outputNums) {
    if (!allowedNums.has(num)) return true;
  }
  return false;
}

// Guard against hallucinated player names (capitalized proper nouns not in known set)
function hasUnexpectedNames(text: string, allowedNames: string[]): boolean {
  const allowedTokens = new Set(
    allowedNames
      .flatMap((n) => n.toLowerCase().split(/\s+/))
      .filter((t) => t.length >= 2)
  );
  // Ignore common cricket/sentence-start words
  const common = new Set([
    'out',
    'four',
    'six',
    'wide',
    'no',
    'ball',
    'bye',
    'byes',
    'leg',
    'run',
    'runs',
    'over',
    'wicket',
    'caught',
    'bowled',
    'lbw',
    'stumped',
    'extra',
    'dot',
    'single',
    'two',
    'three',
    'the',
    'that',
    'what',
    'great',
    'clean',
    'sharp',
    'solid',
    'classic',
    'massive',
    'brilliant',
    'quiet',
    'tight',
    'well',
    'quick',
    'good',
    'big',
    'huge',
    'smart',
    'fine',
    'mid',
    'off',
    'on',
    'deep',
    'cover',
    'point',
    'keeper',
    'stumps',
    'rope',
    'boundary',
    'crease',
    'innings',
  ]);
  const tokens = text.match(/\b[A-Z][a-z]{2,}\b/g) ?? [];
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (!common.has(low) && !allowedTokens.has(low)) {
      return true;
    }
  }
  return false;
}

export async function generateCommentaryLine(
  ball: BallRecord
): Promise<{ text: string; source: 'llm' | 'template' }> {
  const fallback = buildTemplateCommentary(ball);
  const ai = getAiClient();
  if (!ai) {
    return { text: fallback, source: 'template' };
  }
  if (!(await reserveAiCall())) return { text: fallback, source: 'template' };

  const allowedNames = [
    ball.batter,
    ball.nonStriker,
    ball.bowler,
    ball.playerOut ?? '',
    ball.fielder ?? '',
  ].filter(Boolean);

  const facts = [
    `Over ${ball.over}.${ball.ball}`,
    `Batter: ${ball.batter}`,
    `Bowler: ${ball.bowler}`,
    `Runs off bat: ${ball.runsBat}`,
    `Extra: ${ball.extraType} (${ball.runsExtra})`,
    `Wicket: ${ball.wicketType}${ball.playerOut ? ` (${ball.playerOut})` : ''}`,
    ball.fielder ? `Fielder: ${ball.fielder}` : '',
    `Score after: ${ball.scoreAfter.runs}/${ball.scoreAfter.wickets}`,
  ]
    .filter(Boolean)
    .join('. ');

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const result = await Promise.race([
      ai.interactions.create({
        model: GEMINI_MODEL,
        system_instruction:
          'You write one crisp, factual cricket ball-by-ball commentary sentence (max 16 words). Only use player names and numbers explicitly given in the ball facts. No emojis, no hashtags, no quotation marks.',
        input: `Ball facts: ${facts}`,
        generation_config: { thinking_level: 'minimal' },
        store: false,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), 3500)
      ),
    ]);
    clearTimeout(timer);

    const line = (result.output_text ?? '').trim().replace(/^["']|["']$/g, '');
    if (
      !line ||
      line.length > 140 ||
      hasUnexpectedNumbers(line, facts) ||
      hasUnexpectedNames(line, allowedNames)
    ) {
      return { text: fallback, source: 'template' };
    }
    return { text: line, source: 'llm' };
  } catch {
    return { text: fallback, source: 'template' };
  }
}

export async function generateCommentaryBatch(
  balls: BallRecord[]
): Promise<Array<{ factsHash: string; text: string; source: 'llm' | 'template' }>> {
  const fallback = balls.map((ball) => ({
    factsHash: ball.factsHash,
    text: buildTemplateCommentary(ball),
    source: 'template' as const,
  }));
  const ai = getAiClient();
  if (!ai || balls.length === 0) return fallback;
  if (!(await reserveAiCall())) return fallback;

  const entries = balls.map((ball) => ({
    id: ball.factsHash,
    facts: [
      `Over ${ball.over}.${ball.ball}`,
      `Batter: ${ball.batter}`,
      `Bowler: ${ball.bowler}`,
      `Runs off bat: ${ball.runsBat}`,
      `Extra: ${ball.extraType} (${ball.runsExtra})`,
      `Wicket: ${ball.wicketType}${ball.playerOut ? ` (${ball.playerOut})` : ''}`,
      ball.fielder ? `Fielder: ${ball.fielder}` : '',
      `Score after: ${ball.scoreAfter.runs}/${ball.scoreAfter.wickets}`,
    ].filter(Boolean).join('. '),
  }));

  try {
    const result = await Promise.race([
      ai.interactions.create({
        model: GEMINI_MODEL,
        system_instruction:
          'Write exactly one short, factual cricket commentary sentence for each supplied ball. Return JSON with a lines array containing each id and text. Use only facts from that id. Each line must be at most 16 words, with no emojis or quotation marks.',
        input: JSON.stringify(entries),
        generation_config: { thinking_level: 'minimal' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              lines: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { id: { type: 'string' }, text: { type: 'string' } },
                  required: ['id', 'text'],
                },
              },
            },
            required: ['lines'],
          },
        },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    const parsed = JSON.parse(result.output_text ?? '') as {
      lines?: Array<{ id?: string; text?: string }>;
    };
    if (!Array.isArray(parsed.lines)) return fallback;
    const byId = new Map(parsed.lines.map((line) => [line.id, line.text]));
    return balls.map((ball, index) => {
      const text = (byId.get(ball.factsHash) ?? '').trim().replace(/^['"]|['"]$/g, '');
      const facts = entries[index].facts;
      const names = [ball.batter, ball.nonStriker, ball.bowler, ball.playerOut ?? '', ball.fielder ?? ''].filter(Boolean);
      if (!text || text.length > 140 || hasUnexpectedNumbers(text, facts) || hasUnexpectedNames(text, names)) {
        return fallback[index];
      }
      return { factsHash: ball.factsHash, text, source: 'llm' as const };
    });
  } catch {
    return fallback;
  }
}

export async function generateInningsSummary(
  summary: InningsSummary
): Promise<string> {
  const ai = getAiClient();
  if (!ai) return summary.text;
  if (!(await reserveAiCall())) return summary.text;
  const facts = summary.highlights.join(' ');
  const allowedNames = facts.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b/g) ?? [];
  try {
    const result = await Promise.race([
      ai.interactions.create({
        model: GEMINI_MODEL,
        system_instruction:
          'Write a concise, readable cricket innings recap from the supplied facts. Do not add facts, names, or numbers. Return no more than 45 words.',
        input: `Innings facts: ${facts}`,
        generation_config: { thinking_level: 'minimal' },
        store: false,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000)),
    ]);
    const text = (result.output_text ?? '').trim();
    if (!text || text.length > 320 || hasUnexpectedNumbers(text, facts) || hasUnexpectedNames(text, allowedNames)) {
      return summary.text;
    }
    return text;
  } catch {
    return summary.text;
  }
}

export async function routeAskWithGemini(
  question: string,
  players: string[]
): Promise<{ intent: AskIntent; playerName?: string } | null> {
  const ai = getAiClient();
  if (!ai) return null;
  if (!(await reserveAiCall())) return null;

  try {
    const result = await Promise.race([
      ai.interactions.create({
        model: GEMINI_MODEL,
        system_instruction:
          'Classify a cricket fan question into one allowed intent for the current live match. Never answer the question or do math. Pick "unsupported" for forecasts, predictions, opinions, past seasons, or unrelated topics.',
        input: `Question: ${question}\nKnown players in this match: ${players.join(', ')}`,
        generation_config: { thinking_level: 'minimal' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              intent: {
                type: 'string',
                enum: VALID_INTENTS,
              },
              playerName: {
                type: 'string',
                description: 'Exact player name from known players list if relevant, else empty string.',
              },
            },
            required: ['intent'],
          },
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), 3500)
      ),
    ]);

    const raw = (result.output_text ?? '').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { intent?: string; playerName?: string };
    if (!parsed.intent || !VALID_INTENTS.includes(parsed.intent as AskIntent)) {
      return null;
    }
    const validPlayer = parsed.playerName
      ? players.find((p) => p.toLowerCase() === parsed.playerName?.toLowerCase())
      : undefined;
    return {
      intent: parsed.intent as AskIntent,
      playerName: validPlayer,
    };
  } catch {
    return null;
  }
}

export async function moderateChatWithGemini(
  text: string
): Promise<{ allowed: boolean; reason?: string } | null> {
  const ai = getAiClient();
  if (!ai) return null;
  if (!(await reserveAiCall())) return null;

  try {
    const result = await Promise.race([
      ai.interactions.create({
        model: GEMINI_MODEL,
        system_instruction:
          'You moderate live cricket fan chat in English and Hinglish. Flag slurs, harassment, threats, hate speech, sexual abuse, or severe profanity. Normal sports banter ("what a shot", "bowled him!", "come on") is allowed. Return strict JSON.',
        input: `Message: "${text}"`,
        generation_config: { thinking_level: 'minimal' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              allowed: { type: 'boolean' },
              reason: { type: 'string' },
            },
            required: ['allowed'],
          },
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), 1500)
      ),
    ]);

    const raw = (result.output_text ?? '').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { allowed?: boolean; reason?: string };
    if (typeof parsed.allowed !== 'boolean') return null;
    return {
      allowed: parsed.allowed,
      reason: parsed.allowed
        ? undefined
        : parsed.reason || 'Please keep the chat respectful for all fans.',
    };
  } catch {
    // On timeout or error, let local filter stand
    return null;
  }
}
