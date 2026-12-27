// Local English + Hinglish abuse filter handling spaced letters & symbol substitutions.

const LEET_MAP: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '@': 'a',
  '$': 's',
  '5': 's',
  '7': 't',
  '!': 'i',
  '*': '',
  '.': '',
  '-': '',
  '_': '',
  '/': '',
};

const BLOCKED_TERMS = [
  // English profanity / slurs / threats
  'fuck',
  'fucker',
  'fucking',
  'shit',
  'bitch',
  'bastard',
  'asshole',
  'dickhead',
  'cunt',
  'whore',
  'slut',
  'retard',
  'kill yourself',
  'kys',
  'idiot',
  'moron',
  'loser',
  'scam',
  'fixer',
  'matchfixer',
  // Common Hinglish abuse
  'madarchod',
  'bhenchod',
  'behenchod',
  'chutiya',
  'chutiye',
  'bhosdike',
  'bhosdi',
  'gandu',
  'harami',
  'kamina',
  'kamine',
  'kutta',
  'kutte',
  'randi',
  'saala',
  'saale',
  'ullu',
  'gadha',
  'bakwas',
  'bakchodi',
  'mc',
  'bc',
  'mkc',
  'bkc',
  'bkl',
];

export interface ModerationDecision {
  allowed: boolean;
  reason?: string;
}

function normalizeText(input: string): string {
  const lower = input.toLowerCase();
  let mapped = '';
  for (const ch of lower) {
    mapped += ch in LEET_MAP ? LEET_MAP[ch] : ch;
  }
  return mapped.replace(/\s+/g, ' ').trim();
}

function collapseSpaces(input: string): string {
  return input.replace(/[^a-z0-9]/g, '');
}

export function checkLocalModeration(rawText: string): ModerationDecision {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { allowed: false, reason: 'Message cannot be empty.' };
  }
  if (trimmed.length > 280) {
    return {
      allowed: false,
      reason: 'Messages must be 280 characters or fewer.',
    };
  }

  const normalized = normalizeText(trimmed);
  const words = normalized.split(' ');
  const compact = collapseSpaces(normalized);

  for (const term of BLOCKED_TERMS) {
    if (term.includes(' ')) {
      if (normalized.includes(term)) {
        return {
          allowed: false,
          reason: 'Please keep the chat respectful for all fans.',
        };
      }
      continue;
    }

    // Short acronyms match whole words or spaced-out letters (e.g. "b c", "m.c.")
    if (term.length <= 3) {
      if (words.includes(term)) {
        return {
          allowed: false,
          reason: 'Please keep the chat respectful for all fans.',
        };
      }
      const spacedRegex = new RegExp(
        `(?:^|\\s)${term.split('').join('[\\s\\W]*')}(?:\\s|$)`,
        'i'
      );
      if (spacedRegex.test(trimmed)) {
        return {
          allowed: false,
          reason: 'Please keep the chat respectful for all fans.',
        };
      }
      continue;
    }

    // Longer words match substring or collapsed-symbol form ("f u c k", "c.h.u.t.i.y.a")
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordOrPrefix = new RegExp(`\\b${escaped}`, 'i');
    if (wordOrPrefix.test(normalized) || compact.includes(term)) {
      return {
        allowed: false,
        reason: 'Please keep the chat respectful for all fans.',
      };
    }
  }

  // Excessive shouting / spam repetition
  if (/(.)\1{9,}/.test(trimmed)) {
    return {
      allowed: false,
      reason: 'Please avoid repeating the same character.',
    };
  }

  return { allowed: true };
}
