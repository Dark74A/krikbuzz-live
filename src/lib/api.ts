import {
  ApiErrorBody,
  AskResult,
  BallRecord,
  ChatMessageRecord,
  LeaderboardPayload,
  MatchMeta,
  MatchStatePayload,
  PredictionBucket,
  PredictionRecord,
  PublicUser,
  SimulateAction,
} from '../shared/types';

// Session token is held strictly in JS memory (never written to localStorage/sessionStorage).
let memoryToken: string | null = null;

export function setAuthToken(token: string | null) {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const errBody = json as ApiErrorBody | null;
    throw new ApiError(
      res.status,
      errBody?.error?.code ?? 'REQUEST_FAILED',
      errBody?.error?.message ?? `Request failed (${res.status})`
    );
  }
  return json as T;
}

export const api = {
  health: () => request<{ status: string }>('/api/health'),

  signup: (email: string, password: string, name: string) =>
    request<{ token: string; user: PublicUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),

  login: (email: string, password: string) =>
    request<{ token: string; user: PublicUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  me: () => request<{ user: PublicUser }>('/api/auth/me'),

  listMatches: () => request<{ matches: MatchMeta[] }>('/api/matches'),

  getMatchState: (matchId: string) =>
    request<MatchStatePayload>(`/api/matches/${encodeURIComponent(matchId)}/state`),

  getBallsSince: (matchId: string, since: number) =>
    request<{ balls: BallRecord[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?since=${encodeURIComponent(String(since))}`
    ),

  getMyPredictions: (matchId: string) =>
    request<{ predictions: PredictionRecord[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/me`
    ),

  submitPrediction: (
    matchId: string,
    body: { loop: number; innings: 1 | 2; over: number; bucket: PredictionBucket }
  ) =>
    request<{ prediction: PredictionRecord }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  getLeaderboard: (matchId: string) =>
    request<LeaderboardPayload>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard`
    ),

  postChat: (matchId: string, text: string) =>
    request<{ message: ChatMessageRecord }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { method: 'POST', body: JSON.stringify({ text }) }
    ),

  askMatch: (matchId: string, question: string) =>
    request<AskResult>(
      `/api/matches/${encodeURIComponent(matchId)}/ask`,
      { method: 'POST', body: JSON.stringify({ question }) }
    ),

  simulate: (matchId: string, action: SimulateAction) =>
    request<{ match: MatchMeta }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),
};
