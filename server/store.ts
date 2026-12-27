import crypto from 'crypto';
import argon2 from 'argon2';
import { and, desc, eq, gte, gt, lt, or, sql } from 'drizzle-orm';
import {
  BallRecord,
  ChatMessageRecord,
  InningsScorecard,
  InningsSummary,
  LeaderboardEntry,
  LeaderboardPayload,
  MatchMeta,
  PredictionBucket,
  PredictionRecord,
  PublicUser,
  ScoreSnapshot,
  TeamInfo,
  UserRole,
  WsMessage,
} from '../src/shared/types.ts';
import {
  ReplayCursor,
  TOTAL_OVERS,
  applyDelivery,
  buildFactsHash,
  buildTemplateCommentary,
  computeInitialCursor,
  computeOverRuns,
  computePredictionPoints,
  computeScorecard,
  formatOvers,
} from '../src/shared/scoring.ts';
import {
  MATCH_SCRIPTS,
  SeededRng,
  createSeededRng,
  generateDeliveryOutcome,
  pickBowlerForOver,
} from '../src/shared/scripts.ts';
import { db } from './db/client.ts';
import {
  balls as ballsTable,
  chatMessages as chatTable,
  commentary as commentaryTable,
  inningsSummaries as inningsSummariesTable,
  matches as matchesTable,
  predictions as predictionsTable,
  users as usersTable,
  workerLeases as workerLeasesTable,
} from './db/schema.ts';
import { redis } from './redis.ts';
import { generateCommentaryBatch } from './ai.ts';

interface StoredUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  passwordHash: string;
  createdAt: string;
}

export interface MatchRuntime {
  id: string;
  title: string;
  venue: string;
  scriptIndex: number;
  teams: [TeamInfo, TeamInfo];
  currentLoop: number;
  currentInnings: 1 | 2;
  /** Latest monotonically increasing sequence number */
  latestSeq: number;
  cursor: ReplayCursor;
  firstInningsScore: ScoreSnapshot | null;
  tickMs: number;
  paused: boolean;
  rng: SeededRng;
  balls: BallRecord[];
  chatMessages: ChatMessageRecord[];
}

const MAX_BALLS_PER_MATCH = 35_000;
const BALL_RETENTION_MS = 24 * 60 * 60 * 1000;
const TOKEN_TTL_SECONDS = 24 * 60 * 60;
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;

export class StoreError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

class MatchStore {
  private jwtSecret: string;
  private usersByEmail = new Map<string, StoredUser>();
  private usersById = new Map<string, StoredUser>();
  private commentaryCache = new Map<string, { text: string; source: 'llm' | 'template' }>();
  private summaries = new Map<string, InningsSummary>();
  private predictions = new Map<string, PredictionRecord>(); // composite unique key
  private rateLimitBuckets = new Map<string, number[]>();
  private matches = new Map<string, MatchRuntime>();

  constructor() {
    const configuredSecret = process.env.JWT_SECRET?.trim() ?? '';
    if (
      process.env.NODE_ENV === 'production' &&
      (configuredSecret.length < 32 || configuredSecret === 'replace-with-a-long-random-secret')
    ) {
      throw new Error('JWT_SECRET must be a unique random value with at least 32 characters in production.');
    }
    this.jwtSecret =
      configuredSecret.length >= 16
        ? configuredSecret
        : crypto.randomBytes(32).toString('hex');

    this.initMatches();
  }

  async initialize(): Promise<void> {
    const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const passcode = process.env.ADMIN_PASSCODE?.trim();
    if (email && passcode) {
      const passwordHash = await argon2.hash(passcode, { type: argon2.argon2id });
      const user: StoredUser = {
        id: `usr_admin_${crypto.randomUUID().slice(0, 8)}`,
        email,
        name: 'Match Admin',
        role: 'admin',
        passwordHash,
        createdAt: new Date().toISOString(),
      };
      let seededUser = user;
      if (db) {
        const [row] = await db
          .insert(usersTable)
          .values({ ...user, createdAt: new Date(user.createdAt) })
          .onConflictDoUpdate({
            target: usersTable.email,
            set: { name: user.name, role: user.role, passwordHash: user.passwordHash },
          })
          .returning();
        seededUser = {
          id: row.id,
          email,
          name: row.name,
          role: 'admin',
          passwordHash: row.passwordHash,
          createdAt: row.createdAt.toISOString(),
        };
      }
      this.usersByEmail.set(email, seededUser);
      this.usersById.set(seededUser.id, seededUser);
    }
    await this.restoreOrSeedMatches();
    await this.restorePredictionsAndChat();
  }

  async prewarmCommentaryCache(): Promise<void> {
    if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY === 'MY_GEMINI_API_KEY') return;
    const missing = new Map<string, BallRecord>();
    for (let scriptIndex = 0; scriptIndex < MATCH_SCRIPTS.length; scriptIndex++) {
      const runtime = this.createMatchRuntime(`prewarm_${scriptIndex}`, scriptIndex, 2500);
      const firstLoop = runtime.currentLoop;
      for (let guard = 0; guard < 400; guard++) {
        const { ball } = this.recordNextBall(runtime);
        if (ball.loop !== firstLoop) break;
        if (this.commentaryCache.get(ball.factsHash)?.source !== 'llm') {
          missing.set(ball.factsHash, ball);
        }
      }
    }

    const balls = Array.from(missing.values());
    for (let offset = 0; offset < balls.length; offset += 25) {
      const generated = await generateCommentaryBatch(balls.slice(offset, offset + 25));
      for (const line of generated) {
        await this.setCachedCommentary(line.factsHash, line.text, line.source);
      }
      console.log(`Commentary cache warmup: ${Math.min(offset + 25, balls.length)}/${balls.length} balls.`);
    }
  }

  private async restorePredictionsAndChat(): Promise<void> {
    if (!db) return;
    const predictionRows = await db
      .select({ prediction: predictionsTable, userName: usersTable.name })
      .from(predictionsTable)
      .innerJoin(usersTable, eq(predictionsTable.userId, usersTable.id));
    for (const { prediction: row, userName } of predictionRows) {
      const prediction: PredictionRecord = {
        id: row.id,
        userId: row.userId,
        userName,
        matchId: row.matchId,
        loop: row.loop,
        innings: row.innings as 1 | 2,
        over: row.over,
        bucket: row.bucket as PredictionBucket,
        actualRuns: row.actualRuns,
        points: row.points,
        status: row.status as PredictionRecord['status'],
        createdAt: row.createdAt.toISOString(),
      };
      this.predictions.set(this.predictionKey(row.userId, row.matchId, row.loop, row.innings as 1 | 2, row.over), prediction);
    }

    const commentaryRows = await db.select().from(commentaryTable);
    for (const row of commentaryRows) {
      this.commentaryCache.set(row.factsHash, {
        text: row.text,
        source: row.source as 'llm' | 'template',
      });
    }

    const summaryRows = await db.select().from(inningsSummariesTable);
    for (const row of summaryRows) {
      const content = row.highlights as { highlights: string[]; text: string };
      this.summaries.set(`${row.matchId}:${row.loop}:${row.innings}`, {
        matchId: row.matchId,
        loop: row.loop,
        innings: row.innings as 1 | 2,
        highlights: content.highlights,
        text: content.text,
        createdAt: row.createdAt.toISOString(),
      });
    }

    for (const runtime of this.matches.values()) {
      const rows = await db
        .select({ message: chatTable, userName: usersTable.name })
        .from(chatTable)
        .innerJoin(usersTable, eq(chatTable.userId, usersTable.id))
        .where(eq(chatTable.matchId, runtime.id))
        .orderBy(desc(chatTable.createdAt))
        .limit(200);
      runtime.chatMessages = rows.map(({ message, userName }) => ({
        id: message.id,
        matchId: message.matchId,
        userId: message.userId,
        userName,
        text: message.text,
        createdAt: message.createdAt.toISOString(),
      })).reverse();
    }
  }

  async refreshPersistentState(): Promise<void> {
    if (!db) return;
    await this.restoreOrSeedMatches();
    this.predictions.clear();
    this.commentaryCache.clear();
    await this.restorePredictionsAndChat();
  }

  private runtimeState(runtime: MatchRuntime) {
    return {
      currentLoop: runtime.currentLoop,
      currentInnings: runtime.currentInnings,
      latestSeq: runtime.latestSeq,
      cursor: runtime.cursor,
      firstInningsScore: runtime.firstInningsScore,
      paused: runtime.paused,
      rngState: runtime.rng.getState(),
      tickMs: runtime.tickMs,
      scriptIndex: runtime.scriptIndex,
    };
  }

  private async restoreOrSeedMatches(): Promise<void> {
    if (!db) return;
    const database = db;
    const persistedMatches = await database.select().from(matchesTable);
    if (persistedMatches.length === 0) {
      for (const runtime of this.matches.values()) await this.persistInitialMatch(runtime);
      return;
    }

    const restoredIds = new Set<string>();
    for (const row of persistedMatches) {
      const runtime = this.matches.get(row.id);
      if (!runtime) continue;
      restoredIds.add(runtime.id);
      const saved = row.state as ReturnType<MatchStore['runtimeState']>;
      runtime.title = row.title;
      runtime.venue = row.venue;
      runtime.teams = row.teams as [TeamInfo, TeamInfo];
      runtime.currentLoop = saved.currentLoop;
      runtime.currentInnings = saved.currentInnings;
      runtime.latestSeq = row.latestSeq;
      runtime.cursor = saved.cursor;
      runtime.firstInningsScore = saved.firstInningsScore;
      runtime.paused = saved.paused;
      runtime.tickMs = saved.tickMs;
      runtime.scriptIndex = saved.scriptIndex;
      runtime.rng = createSeededRng(0);
      runtime.rng.setState(saved.rngState);

      const rows = await database
        .select({ record: ballsTable.record })
        .from(ballsTable)
        .where(and(eq(ballsTable.matchId, runtime.id), gte(ballsTable.createdAt, new Date(Date.now() - BALL_RETENTION_MS))))
        .orderBy(desc(ballsTable.seq))
        .limit(MAX_BALLS_PER_MATCH);
      runtime.balls = rows.map((item) => item.record as BallRecord).reverse();
    }
    for (const runtime of this.matches.values()) {
      if (!restoredIds.has(runtime.id)) await this.persistInitialMatch(runtime);
    }
  }

  private async persistInitialMatch(runtime: MatchRuntime): Promise<void> {
    if (!db) return;
    const database = db;
    await database.transaction(async (tx) => {
      await tx.insert(matchesTable).values({
        id: runtime.id,
        title: runtime.title,
        venue: runtime.venue,
        teams: runtime.teams,
        status: runtime.paused ? 'paused' : 'live',
        currentLoop: runtime.currentLoop,
        innings: runtime.currentInnings,
        latestSeq: runtime.latestSeq,
        state: this.runtimeState(runtime),
      }).onConflictDoNothing();
      if (runtime.balls.length > 0) {
        await tx.insert(ballsTable).values(runtime.balls.map((ball) => ({
          matchId: runtime.id,
          seq: ball.seq,
          loop: ball.loop,
          innings: ball.innings,
          over: ball.over,
          ball: ball.ball,
          record: ball,
          createdAt: new Date(ball.timestamp),
        }))).onConflictDoNothing();
      }
    });
  }

  private buildInningsSummary(runtime: MatchRuntime, loop: number, innings: 1 | 2): InningsSummary {
    const { batting, bowling } = this.getTeamsForInnings(runtime, innings);
    const cardsBalls = runtime.balls.filter((ball) => ball.loop === loop && ball.innings === innings);
    const card = computeScorecard(innings, cardsBalls, batting, bowling);
    const topBatter = [...card.batters].filter((row) => row.didBat)
      .sort((a, b) => b.runs - a.runs || b.balls - a.balls)[0];
    const topBowler = [...card.bowlers]
      .sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
    const highlights = [
      topBatter
        ? `${topBatter.name} top-scored with ${topBatter.runs} runs from ${topBatter.balls} balls.`
        : `${batting.name} completed the innings.`,
      topBowler
        ? `${topBowler.name} took ${topBowler.wickets} wickets and conceded ${topBowler.runs} runs.`
        : `${bowling.name} bowled the innings.`,
      `${batting.code} finished on ${card.runs} for ${card.wickets} after ${card.oversText} overs.`,
    ];
    return {
      matchId: runtime.id,
      loop,
      innings,
      highlights,
      text: highlights.join(' '),
      createdAt: new Date().toISOString(),
    };
  }

  getInningsSummaries(matchId: string, loop?: number): InningsSummary[] {
    return Array.from(this.summaries.values())
      .filter((summary) => summary.matchId === matchId && (loop === undefined || summary.loop === loop))
      .sort((a, b) => a.loop - b.loop || a.innings - b.innings);
  }

  async updateSummaryText(summary: InningsSummary, text: string): Promise<void> {
    const updated = { ...summary, text };
    this.summaries.set(`${summary.matchId}:${summary.loop}:${summary.innings}`, updated);
    if (db) {
      await db.update(inningsSummariesTable).set({
        highlights: { highlights: updated.highlights, text: updated.text },
      }).where(and(
        eq(inningsSummariesTable.matchId, updated.matchId),
        eq(inningsSummariesTable.loop, updated.loop),
        eq(inningsSummariesTable.innings, updated.innings)
      ));
    }
  }

  async persistDelivery(
    runtime: MatchRuntime,
    ball: BallRecord,
    ownerId: string
  ): Promise<{ predictions: PredictionRecord[]; summary?: InningsSummary }> {
    const summary = ball.scoreAfter.inningsComplete
      ? this.buildInningsSummary(runtime, ball.loop, ball.innings)
      : undefined;
    if (!db) {
      if (summary) this.summaries.set(`${summary.matchId}:${summary.loop}:${summary.innings}`, summary);
      return { predictions: [], summary };
    }
    const database = db;
    const scoredRecords = await database.transaction(async (tx) => {
      const scored: PredictionRecord[] = [];
      const [lease] = await tx.select().from(workerLeasesTable)
        .where(eq(workerLeasesTable.name, 'match-simulator')).for('update');
      if (!lease || lease.ownerId !== ownerId || lease.expiresAt.getTime() <= Date.now()) {
        throw new Error('Simulator worker lease is no longer held.');
      }
      await tx.select({ id: matchesTable.id }).from(matchesTable)
        .where(eq(matchesTable.id, runtime.id)).for('update');
      await tx.insert(ballsTable).values({
        matchId: runtime.id,
        seq: ball.seq,
        loop: ball.loop,
        innings: ball.innings,
        over: ball.over,
        ball: ball.ball,
        record: ball,
        createdAt: new Date(ball.timestamp),
      });
      await tx.update(matchesTable).set({
        title: runtime.title,
        venue: runtime.venue,
        teams: runtime.teams,
        status: runtime.paused ? 'paused' : 'live',
        currentLoop: runtime.currentLoop,
        innings: runtime.currentInnings,
        latestSeq: runtime.latestSeq,
        state: this.runtimeState(runtime),
      }).where(eq(matchesTable.id, runtime.id));

      const overEnded = (ball.extraType !== 'wide' && ball.extraType !== 'no_ball' && ball.legalBallInOver === 6)
        || ball.scoreAfter.inningsComplete;
      if (overEnded) {
        const actualRuns = computeOverRuns(runtime.balls.filter((item) =>
          item.loop === ball.loop && item.innings === ball.innings && item.over === ball.over
        ));
        const pending = await tx.select({ prediction: predictionsTable, userName: usersTable.name })
          .from(predictionsTable)
          .innerJoin(usersTable, eq(predictionsTable.userId, usersTable.id))
          .where(and(
            eq(predictionsTable.matchId, runtime.id),
            eq(predictionsTable.loop, ball.loop),
            eq(predictionsTable.innings, ball.innings),
            eq(predictionsTable.over, ball.over),
            eq(predictionsTable.status, 'pending')
          ));
        for (const prediction of pending) {
          const [updated] = await tx.update(predictionsTable).set({
            actualRuns,
            points: computePredictionPoints(prediction.prediction.bucket as PredictionBucket, actualRuns),
            status: 'scored',
          }).where(eq(predictionsTable.id, prediction.prediction.id)).returning();
          if (updated) {
            const record: PredictionRecord = {
              id: updated.id,
              userId: updated.userId,
              userName: prediction.userName,
              matchId: updated.matchId,
              loop: updated.loop,
              innings: updated.innings as 1 | 2,
              over: updated.over,
              bucket: updated.bucket as PredictionBucket,
              actualRuns: updated.actualRuns,
              points: updated.points,
              status: 'scored',
              createdAt: updated.createdAt.toISOString(),
            };
            scored.push(record);
          }
        }
      }
      if (ball.scoreAfter.inningsComplete) {
        await tx.update(predictionsTable).set({ points: 0, status: 'void' }).where(and(
          eq(predictionsTable.matchId, runtime.id),
          eq(predictionsTable.loop, ball.loop),
          eq(predictionsTable.innings, ball.innings),
          gt(predictionsTable.over, ball.over),
          eq(predictionsTable.status, 'pending')
        ));
        if (summary) {
          await tx.insert(inningsSummariesTable).values({
            matchId: summary.matchId,
            loop: summary.loop,
            innings: summary.innings,
            highlights: { highlights: summary.highlights, text: summary.text },
            createdAt: new Date(summary.createdAt),
          }).onConflictDoNothing();
        }
      }
      await tx.update(predictionsTable).set({ points: 0, status: 'void' }).where(and(
        eq(predictionsTable.matchId, runtime.id),
        lt(predictionsTable.loop, runtime.currentLoop),
        eq(predictionsTable.status, 'pending')
      ));
      if (runtime.latestSeq % 100 === 0) {
        await tx.delete(ballsTable).where(and(
          eq(ballsTable.matchId, runtime.id),
          lt(ballsTable.createdAt, new Date(Date.now() - BALL_RETENTION_MS))
        ));
      }
      return { scored, summary };
    });
    for (const record of scoredRecords.scored) {
      this.predictions.set(this.predictionKey(record.userId, record.matchId, record.loop, record.innings, record.over), record);
    }
    if (scoredRecords.summary) {
      this.summaries.set(
        `${scoredRecords.summary.matchId}:${scoredRecords.summary.loop}:${scoredRecords.summary.innings}`,
        scoredRecords.summary
      );
    }
    return { predictions: scoredRecords.scored, summary: scoredRecords.summary };
  }

  async persistMatchState(runtime: MatchRuntime): Promise<void> {
    if (!db) return;
    await db.update(matchesTable).set({
      title: runtime.title,
      venue: runtime.venue,
      teams: runtime.teams,
      status: runtime.paused ? 'paused' : 'live',
      currentLoop: runtime.currentLoop,
      innings: runtime.currentInnings,
      latestSeq: runtime.latestSeq,
      state: this.runtimeState(runtime),
    }).where(eq(matchesTable.id, runtime.id));
  }

  async acquireSimulatorLease(ownerId: string): Promise<boolean> {
    if (!db) return true;
    const now = new Date();
    const rows = await db.insert(workerLeasesTable).values({
      name: 'match-simulator',
      ownerId,
      expiresAt: new Date(now.getTime() + 15_000),
      updatedAt: now,
    }).onConflictDoUpdate({
      target: workerLeasesTable.name,
      set: { ownerId, expiresAt: new Date(now.getTime() + 15_000), updatedAt: now },
      setWhere: or(lt(workerLeasesTable.expiresAt, now), eq(workerLeasesTable.ownerId, ownerId)),
    }).returning({ ownerId: workerLeasesTable.ownerId });
    return rows.length > 0;
  }

  async releaseSimulatorLease(ownerId: string): Promise<void> {
    if (!db) return;
    await db.update(workerLeasesTable).set({ expiresAt: new Date(), updatedAt: new Date() }).where(and(
      eq(workerLeasesTable.name, 'match-simulator'),
      eq(workerLeasesTable.ownerId, ownerId)
    ));
  }

  private initMatches() {
    this.matches.set('demo', this.createMatchRuntime('demo', 0, 2500));
    this.matches.set('floodlight', this.createMatchRuntime('floodlight', 2, 2500));

    // Advance 'demo' through innings 1 + 10.2 overs of innings 2 so fans see an active chase immediately
    const demo = this.matches.get('demo')!;
    this.fastForwardMatch(demo, 2, 10 * 6 + 2);

    // Advance 'floodlight' through 4.3 overs of innings 1
    const flood = this.matches.get('floodlight')!;
    this.fastForwardMatch(flood, 1, 4 * 6 + 3);
  }

  private createMatchRuntime(
    id: string,
    scriptIndex: number,
    tickMs: number
  ): MatchRuntime {
    const script = MATCH_SCRIPTS[scriptIndex % MATCH_SCRIPTS.length];
    return {
      id,
      title: script.title,
      venue: script.venue,
      scriptIndex: scriptIndex % MATCH_SCRIPTS.length,
      teams: script.teams,
      currentLoop: 1,
      currentInnings: 1,
      latestSeq: 0,
      cursor: computeInitialCursor(script.teams[0], null),
      firstInningsScore: null,
      tickMs,
      paused: false,
      rng: createSeededRng(script.seed + 1000),
      balls: [],
      chatMessages: [],
    };
  }

  private fastForwardMatch(
    runtime: MatchRuntime,
    targetInnings: 1 | 2,
    targetLegalBallsInTargetInnings: number
  ) {
    let guard = 0;
    while (guard < 300) {
      guard++;
      if (
        runtime.currentInnings === targetInnings &&
        runtime.cursor.legalBalls >= targetLegalBallsInTargetInnings
      ) {
        break;
      }
      this.recordNextBall(runtime);
    }
  }

  private toPublicUser(user: StoredUser): PublicUser {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    };
  }

  async signup(emailRaw: string, password: string, nameRaw: string): Promise<{
    token: string;
    user: PublicUser;
  }> {
    const email = emailRaw.trim().toLowerCase();
    const name = nameRaw.trim();
    if (!db && this.usersByEmail.has(email)) {
      throw new StoreError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    // Signup ALWAYS creates a fan — no request can ever set role.
    const user: StoredUser = {
      id: `usr_${crypto.randomUUID().slice(0, 10)}`,
      email,
      name,
      role: 'fan',
      passwordHash,
      createdAt: new Date().toISOString(),
    };
    if (db) {
      try {
        const [row] = await db
          .insert(usersTable)
          .values({ ...user, createdAt: new Date(user.createdAt) })
          .returning();
        user.id = row.id;
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new StoreError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
        }
        throw error;
      }
    }
    this.usersByEmail.set(email, user);
    this.usersById.set(user.id, user);
    const pub = this.toPublicUser(user);
    return { token: this.signToken(pub), user: pub };
  }

  async login(emailRaw: string, password: string): Promise<{ token: string; user: PublicUser }> {
    const email = emailRaw.trim().toLowerCase();
    let user = this.usersByEmail.get(email);
    if (db) {
      const [row] = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
      user = row
        ? { id: row.id, email: row.email, name: row.name, role: row.role as UserRole, passwordHash: row.passwordHash, createdAt: row.createdAt.toISOString() }
        : undefined;
    }
    if (!user || !(await argon2.verify(user.passwordHash, password))) {
      throw new StoreError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }
    this.usersByEmail.set(email, user);
    this.usersById.set(user.id, user);
    const pub = this.toPublicUser(user);
    return { token: this.signToken(pub), user: pub };
  }

  private signToken(user: PublicUser): string {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        sub: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
      })
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.jwtSecret)
      .update(`${header}.${payload}`)
      .digest('base64url');
    return `${header}.${payload}.${sig}`;
  }

  verifyToken(token: string | undefined | null): PublicUser | null {
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, sig] = parts;
    const expected = crypto
      .createHmac('sha256', this.jwtSecret)
      .update(`${header}.${payload}`)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        sub?: string;
        email?: string;
        name?: string;
        role?: UserRole;
        exp?: number;
      };
      if (!data.sub || !data.email || !data.name || !data.role || !data.exp || Math.floor(Date.now() / 1000) >= data.exp) return null;
      if (data.role !== 'fan' && data.role !== 'admin') return null;
      return { id: data.sub, email: data.email, name: data.name, role: data.role };
    } catch {
      return null;
    }
  }

  listMatchIds(): string[] {
    return Array.from(this.matches.keys());
  }

  getMatch(matchId: string): MatchRuntime | undefined {
    return this.matches.get(matchId);
  }

  applyRemoteMessage(message: WsMessage): void {
    const runtime = this.matches.get(message.matchId);
    if (!runtime) return;
    if (message.type === 'ball') {
      const { ball, match } = message;
      if (ball.seq <= runtime.latestSeq) return;
      if (!runtime.balls.some((item) => item.seq === ball.seq)) runtime.balls.push(ball);
      runtime.currentLoop = match.currentLoop;
      runtime.currentInnings = match.currentInnings;
      runtime.latestSeq = Math.max(runtime.latestSeq, ball.seq);
      runtime.title = match.title;
      runtime.venue = match.venue;
      runtime.scriptIndex = match.scriptIndex;
      runtime.teams = match.teams;
      runtime.firstInningsScore = match.firstInningsScore;
      runtime.paused = match.paused;
      runtime.cursor = {
        runs: match.score.runs,
        wickets: match.score.wickets,
        legalBalls: match.score.legalBalls,
        legalBallsInOver: match.score.legalBalls % 6,
        striker: match.striker,
        nonStriker: match.nonStriker,
        nextBatterIndex: Math.min(11, 2 + match.score.wickets),
        inningsComplete: match.score.inningsComplete,
        matchComplete: match.score.matchComplete,
        resultText: match.score.resultText,
        target: match.score.target,
      };
      this.pruneBalls(runtime);
      return;
    }
    if (message.type === 'commentary') {
      this.applyCommentaryToBall(message.matchId, message.seq, message.text, message.source);
    } else if (message.type === 'chat') {
      if (!runtime.chatMessages.some((item) => item.id === message.message.id)) {
        runtime.chatMessages.push(message.message);
        if (runtime.chatMessages.length > 200) runtime.chatMessages.shift();
      }
    } else if (message.type === 'prediction_result') {
      for (const record of message.results) {
        this.predictions.set(
          this.predictionKey(record.userId, record.matchId, record.loop, record.innings, record.over),
          record
        );
      }
    } else if (message.type === 'summary') {
      this.summaries.set(
        `${message.summary.matchId}:${message.summary.loop}:${message.summary.innings}`,
        message.summary
      );
    } else if (message.type === 'match_meta') {
      runtime.paused = message.match.paused;
      runtime.currentLoop = message.match.currentLoop;
      runtime.currentInnings = message.match.currentInnings;
      runtime.latestSeq = Math.max(runtime.latestSeq, message.match.latestSeq);
      runtime.cursor = {
        ...runtime.cursor,
        runs: message.match.score.runs,
        wickets: message.match.score.wickets,
        legalBalls: message.match.score.legalBalls,
        legalBallsInOver: message.match.score.legalBalls % 6,
        striker: message.match.striker,
        nonStriker: message.match.nonStriker,
        inningsComplete: message.match.score.inningsComplete,
        matchComplete: message.match.score.matchComplete,
        resultText: message.match.score.resultText,
        target: message.match.score.target,
      };
    }
  }

  private getTeamsForInnings(runtime: MatchRuntime, innings: 1 | 2): {
    batting: TeamInfo;
    bowling: TeamInfo;
  } {
    return innings === 1
      ? { batting: runtime.teams[0], bowling: runtime.teams[1] }
      : { batting: runtime.teams[1], bowling: runtime.teams[0] };
  }

  getNextPredictOver(runtime: MatchRuntime): {
    loop: number;
    innings: 1 | 2;
    over: number;
    label: string;
  } {
    const activeOver = Math.min(
      TOTAL_OVERS,
      Math.floor(runtime.cursor.legalBalls / 6) + 1
    );
    // If current innings still has a next over (<= 20)
    if (!runtime.cursor.inningsComplete && activeOver < TOTAL_OVERS) {
      const targetOver = activeOver + 1;
      return {
        loop: runtime.currentLoop,
        innings: runtime.currentInnings,
        over: targetOver,
        label: `Innings ${runtime.currentInnings}, Over ${targetOver}`,
      };
    }
    // Over 1 of next innings (no break!)
    if (runtime.currentInnings === 1) {
      return {
        loop: runtime.currentLoop,
        innings: 2,
        over: 1,
        label: 'Innings 2, Over 1',
      };
    }
    // Over 1 of next loop
    return {
      loop: runtime.currentLoop + 1,
      innings: 1,
      over: 1,
      label: 'Next match, Over 1',
    };
  }

  getMatchMeta(runtime: MatchRuntime): MatchMeta {
    const { batting, bowling } = this.getTeamsForInnings(
      runtime,
      runtime.currentInnings
    );
    const activeOver = Math.min(
      TOTAL_OVERS,
      Math.floor(runtime.cursor.legalBalls / 6) + 1
    );
    const bowler = pickBowlerForOver(bowling, activeOver);
    const score: ScoreSnapshot = {
      runs: runtime.cursor.runs,
      wickets: runtime.cursor.wickets,
      legalBalls: runtime.cursor.legalBalls,
      oversText: formatOvers(runtime.cursor.legalBalls),
      runRate:
        runtime.cursor.legalBalls > 0
          ? Number(((runtime.cursor.runs * 6) / runtime.cursor.legalBalls).toFixed(2))
          : 0,
      target: runtime.cursor.target,
      requiredRate:
        runtime.cursor.target !== null && runtime.cursor.legalBalls < TOTAL_OVERS * 6
          ? Number(
              (
                (Math.max(0, runtime.cursor.target - runtime.cursor.runs) * 6) /
                Math.max(1, TOTAL_OVERS * 6 - runtime.cursor.legalBalls)
              ).toFixed(2)
            )
          : null,
      inningsComplete: runtime.cursor.inningsComplete,
      matchComplete: runtime.cursor.matchComplete,
      resultText: runtime.cursor.resultText,
    };

    return {
      id: runtime.id,
      title: runtime.title,
      venue: runtime.venue,
      status: runtime.paused ? 'paused' : 'live',
      scriptIndex: runtime.scriptIndex,
      teams: runtime.teams,
      currentLoop: runtime.currentLoop,
      currentInnings: runtime.currentInnings,
      currentOver: activeOver,
      tickMs: runtime.tickMs,
      paused: runtime.paused,
      latestSeq: runtime.latestSeq,
      score,
      firstInningsScore: runtime.firstInningsScore,
      battingTeamCode: batting.code,
      bowlingTeamCode: bowling.code,
      striker: runtime.cursor.striker,
      nonStriker: runtime.cursor.nonStriker,
      bowler,
      nextPredictOver: this.getNextPredictOver(runtime),
    };
  }

  getBallsSince(matchId: string, sinceSeq: number): BallRecord[] {
    const runtime = this.matches.get(matchId);
    if (!runtime) throw new StoreError(404, 'MATCH_NOT_FOUND', 'Match not found.');
    return runtime.balls.filter((b) => b.seq > sinceSeq);
  }

  getLoopBalls(runtime: MatchRuntime, loop: number): BallRecord[] {
    return runtime.balls.filter((b) => b.loop === loop);
  }

  getScorecards(runtime: MatchRuntime): InningsScorecard[] {
    const loopBalls = this.getLoopBalls(runtime, runtime.currentLoop);
    const meta = this.getMatchMeta(runtime);
    const cards: InningsScorecard[] = [];

    const first = this.getTeamsForInnings(runtime, 1);
    cards.push(
      computeScorecard(
        1,
        loopBalls,
        first.batting,
        first.bowling,
        runtime.currentInnings === 1 ? meta.striker : undefined,
        runtime.currentInnings === 1 ? meta.nonStriker : undefined,
        runtime.currentInnings === 1 ? meta.bowler : undefined
      )
    );

    if (runtime.currentInnings === 2) {
      const second = this.getTeamsForInnings(runtime, 2);
      cards.push(
        computeScorecard(
          2,
          loopBalls,
          second.batting,
          second.bowling,
          meta.striker,
          meta.nonStriker,
          meta.bowler
        )
      );
    }

    return cards;
  }

  getCachedCommentary(factsHash: string) {
    return this.commentaryCache.get(factsHash);
  }

  async setCachedCommentary(
    factsHash: string,
    text: string,
    source: 'llm' | 'template'
  ): Promise<void> {
    this.commentaryCache.set(factsHash, { text, source });
    if (db) {
      await db.insert(commentaryTable).values({ factsHash, text, source })
        .onConflictDoUpdate({ target: commentaryTable.factsHash, set: { text, source } });
    }
  }

  async applyCommentaryToBall(
    matchId: string,
    seq: number,
    text: string,
    source: 'llm' | 'template'
  ): Promise<void> {
    const runtime = this.matches.get(matchId);
    if (!runtime) return;
    const ball = runtime.balls.find((b) => b.seq === seq);
    if (ball) {
      ball.commentary = text;
      ball.commentarySource = source;
      if (db) {
        await db.update(ballsTable).set({ record: ball }).where(and(
          eq(ballsTable.matchId, matchId), eq(ballsTable.seq, seq)
        ));
      }
    }
  }

  /**
   * Starts the next script loop while preserving monotonic seq!
   */
  startNewLoop(runtime: MatchRuntime): MatchMeta {
    const nextScriptIndex = (runtime.scriptIndex + 1) % MATCH_SCRIPTS.length;
    const script = MATCH_SCRIPTS[nextScriptIndex];
    const nextLoop = runtime.currentLoop + 1;

    // Void any pending predictions from the abandoned loop
    for (const pred of this.predictions.values()) {
      if (
        pred.matchId === runtime.id &&
        pred.status === 'pending' &&
        pred.loop < nextLoop
      ) {
        pred.status = 'void';
        pred.points = 0;
      }
    }

    runtime.scriptIndex = nextScriptIndex;
    runtime.title = script.title;
    runtime.venue = script.venue;
    runtime.teams = script.teams;
    runtime.currentLoop = nextLoop;
    runtime.currentInnings = 1;
    runtime.firstInningsScore = null;
    runtime.cursor = computeInitialCursor(script.teams[0], null);
    runtime.rng = createSeededRng(script.seed + nextLoop * 1000);
    return this.getMatchMeta(runtime);
  }

  /**
   * Single atomic delivery step (acts as the DB transaction):
   * - Advances innings/loop if previous delivery ended it
   * - Assigns monotonic seq
   * - Stores ball
   * - Scores any completed over predictions
   * - Emits innings summary when innings ends
   */
  recordNextBall(
    runtime: MatchRuntime,
    forced?: 'wicket' | 'six' | 'four'
  ): {
    ball: BallRecord;
    match: MatchMeta;
    needsAiCommentary: boolean;
    scoredOver?: {
      loop: number;
      innings: 1 | 2;
      over: number;
      actualRuns: number;
      results: PredictionRecord[];
    };
  } {
    // Roll forward without pause when previous innings/match finished
    if (runtime.cursor.inningsComplete) {
      if (runtime.currentInnings === 1) {
        const firstScore = this.getMatchMeta(runtime).score;
        runtime.firstInningsScore = firstScore;
        runtime.currentInnings = 2;
        const secondBatting = runtime.teams[1];
        runtime.cursor = computeInitialCursor(secondBatting, firstScore.runs + 1);
      } else {
        this.startNewLoop(runtime);
      }
    }

    const { batting, bowling } = this.getTeamsForInnings(
      runtime,
      runtime.currentInnings
    );
    const overNumber = Math.floor(runtime.cursor.legalBalls / 6) + 1;
    const ballNumberInOver = runtime.cursor.legalBallsInOver + 1;
    const bowler = pickBowlerForOver(bowling, overNumber);

    let outcome = generateDeliveryOutcome(
      runtime.rng,
      overNumber,
      runtime.cursor.striker,
      runtime.cursor.nonStriker,
      bowling
    );
    if (forced === 'wicket') {
      outcome = {
        runsBat: 0,
        extraType: 'none',
        runsExtra: 0,
        wicketType: 'bowled',
        playerOut: runtime.cursor.striker,
        fielder: null,
      };
    } else if (forced === 'six') {
      outcome = {
        runsBat: 6,
        extraType: 'none',
        runsExtra: 0,
        wicketType: 'none',
        playerOut: null,
        fielder: null,
      };
    } else if (forced === 'four') {
      outcome = {
        runsBat: 4,
        extraType: 'none',
        runsExtra: 0,
        wicketType: 'none',
        playerOut: null,
        fielder: null,
      };
    }

    const { nextCursor, scoreAfter } = applyDelivery(
      runtime.cursor,
      outcome,
      batting,
      bowling,
      runtime.currentInnings
    );

    runtime.latestSeq += 1;
    const seq = runtime.latestSeq;

    const factsHash = buildFactsHash({
      innings: runtime.currentInnings,
      over: overNumber,
      ball: ballNumberInOver,
      batter: runtime.cursor.striker,
      bowler,
      runsBat: outcome.runsBat,
      extraType: outcome.extraType,
      runsExtra: outcome.runsExtra,
      wicketType: outcome.wicketType,
      playerOut: outcome.playerOut,
    });

    const cached = this.commentaryCache.get(factsHash);
    const templateText = buildTemplateCommentary({
      batter: runtime.cursor.striker,
      bowler,
      runsBat: outcome.runsBat,
      extraType: outcome.extraType,
      runsExtra: outcome.runsExtra,
      wicketType: outcome.wicketType,
      playerOut: outcome.playerOut,
      fielder: outcome.fielder,
      over: overNumber,
      ball: ballNumberInOver,
    });

    const ball: BallRecord = {
      matchId: runtime.id,
      seq,
      loop: runtime.currentLoop,
      innings: runtime.currentInnings,
      over: overNumber,
      ball: ballNumberInOver,
      legalBallInOver:
        outcome.extraType !== 'wide' && outcome.extraType !== 'no_ball'
          ? Math.min(6, runtime.cursor.legalBallsInOver + 1)
          : runtime.cursor.legalBallsInOver,
      battingTeam: batting.code,
      bowlingTeam: bowling.code,
      batter: runtime.cursor.striker,
      nonStriker: runtime.cursor.nonStriker,
      bowler,
      runsBat: outcome.runsBat,
      extraType: outcome.extraType,
      runsExtra: outcome.runsExtra,
      wicketType: outcome.wicketType,
      playerOut: outcome.playerOut,
      fielder: outcome.fielder,
      factsHash,
      commentary: cached?.text ?? templateText,
      commentarySource: cached?.source ?? 'template',
      timestamp: new Date().toISOString(),
      scoreAfter,
      isForced: Boolean(forced),
    };

    runtime.cursor = nextCursor;
    runtime.balls.push(ball);
    this.pruneBalls(runtime);

    // Check if this over just ended (legal 6th ball) OR innings ended early
    let scoredOver:
      | {
          loop: number;
          innings: 1 | 2;
          over: number;
          actualRuns: number;
          results: PredictionRecord[];
        }
      | undefined;

    const legalSixthBall =
      ball.extraType !== 'wide' &&
      ball.extraType !== 'no_ball' &&
      ball.legalBallInOver === 6;

    if (legalSixthBall || scoreAfter.inningsComplete) {
      const ovBalls = runtime.balls.filter(
        (b) =>
          b.loop === ball.loop &&
          b.innings === ball.innings &&
          b.over === ball.over
      );
      const actualRuns = computeOverRuns(ovBalls);
      const results = this.scoreOverPredictions(
        runtime.id,
        ball.loop,
        ball.innings,
        ball.over,
        actualRuns
      );
      if (results.length > 0) {
        scoredOver = {
          loop: ball.loop,
          innings: ball.innings,
          over: ball.over,
          actualRuns,
          results,
        };
      }
    }

    // If innings ended early, void any predictions for overs that never started
    if (scoreAfter.inningsComplete) {
      for (const pred of this.predictions.values()) {
        if (
          pred.matchId === runtime.id &&
          pred.loop === ball.loop &&
          pred.innings === ball.innings &&
          pred.over > ball.over &&
          pred.status === 'pending'
        ) {
          pred.status = 'void';
          pred.points = 0;
        }
      }
    }
    return {
      ball,
      match: this.getMatchMeta(runtime),
      needsAiCommentary: !cached && (Boolean(forced) || ball.wicketType !== 'none' || ball.runsBat === 6),
      scoredOver,
    };
  }

  private pruneBalls(runtime: MatchRuntime) {
    if (runtime.balls.length <= MAX_BALLS_PER_MATCH) return;
    const cutoff = Date.now() - BALL_RETENTION_MS;
    const firstKeep = runtime.balls.findIndex(
      (b) => new Date(b.timestamp).getTime() >= cutoff
    );
    if (firstKeep > 0) {
      runtime.balls.splice(0, firstKeep);
    }
    if (runtime.balls.length > MAX_BALLS_PER_MATCH) {
      runtime.balls.splice(0, runtime.balls.length - MAX_BALLS_PER_MATCH);
    }
  }

  private predictionKey(
    userId: string,
    matchId: string,
    loop: number,
    innings: 1 | 2,
    over: number
  ): string {
    return `${userId}:${matchId}:${loop}:${innings}:${over}`;
  }

  async createPrediction(
    user: PublicUser,
    matchId: string,
    loop: number,
    innings: 1 | 2,
    over: number,
    bucket: PredictionBucket
  ): Promise<PredictionRecord> {
    const runtime = this.matches.get(matchId);
    if (!runtime) throw new StoreError(404, 'MATCH_NOT_FOUND', 'Match not found.');
    const key = this.predictionKey(user.id, matchId, loop, innings, over);
    const record: PredictionRecord = {
      id: `prd_${crypto.randomUUID().slice(0, 10)}`,
      userId: user.id,
      userName: user.name,
      matchId,
      loop,
      innings,
      over,
      bucket,
      actualRuns: null,
      points: null,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };

    const assertOpen = (overStarted: boolean) => {
      if (
        overStarted ||
        loop < runtime.currentLoop ||
        (loop === runtime.currentLoop && innings < runtime.currentInnings)
      ) {
        throw new StoreError(409, 'OVER_LOCKED', `Over ${over} is already locked.`);
      }
      const allowedTarget = this.getNextPredictOver(runtime);
      if (loop !== allowedTarget.loop || innings !== allowedTarget.innings || over !== allowedTarget.over) {
        throw new StoreError(409, 'OVER_NOT_OPEN', `Predictions are currently open for ${allowedTarget.label}.`);
      }
      if (this.predictions.has(key)) {
        throw new StoreError(409, 'ALREADY_PREDICTED', `You already submitted a prediction for over ${over}.`);
      }
    };

    if (db) {
      try {
        await db.transaction(async (tx) => {
          await tx.select({ id: matchesTable.id }).from(matchesTable)
            .where(eq(matchesTable.id, matchId)).for('update');
          const [started] = await tx.select({ seq: ballsTable.seq }).from(ballsTable).where(and(
            eq(ballsTable.matchId, matchId),
            eq(ballsTable.loop, loop),
            eq(ballsTable.innings, innings),
            eq(ballsTable.over, over)
          )).limit(1);
          assertOpen(Boolean(started) || runtime.balls.some((b) => b.loop === loop && b.innings === innings && b.over === over));
          await tx.insert(predictionsTable).values({
            id: record.id,
            userId: record.userId,
            matchId: record.matchId,
            loop: record.loop,
            innings: record.innings,
            over: record.over,
            bucket: record.bucket,
            actualRuns: null,
            points: null,
            status: 'pending',
            createdAt: new Date(record.createdAt),
          });
        });
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new StoreError(409, 'ALREADY_PREDICTED', `You already submitted a prediction for over ${over}.`);
        }
        throw error;
      }
    } else {
      assertOpen(runtime.balls.some((b) => b.loop === loop && b.innings === innings && b.over === over));
    }

    if (this.predictions.has(key)) {
      throw new StoreError(
        409,
        'ALREADY_PREDICTED',
        `You already submitted a prediction for over ${over}.`
      );
    }
    this.predictions.set(key, record);
    return record;
  }

  async getUserPredictions(userId: string, matchId: string): Promise<PredictionRecord[]> {
    if (db) {
      const rows = await db.select({ prediction: predictionsTable, userName: usersTable.name })
        .from(predictionsTable)
        .innerJoin(usersTable, eq(predictionsTable.userId, usersTable.id))
        .where(and(eq(predictionsTable.userId, userId), eq(predictionsTable.matchId, matchId)))
        .orderBy(desc(predictionsTable.createdAt))
        .limit(20);
      return rows.map(({ prediction: row, userName }) => ({
        id: row.id,
        userId: row.userId,
        userName,
        matchId: row.matchId,
        loop: row.loop,
        innings: row.innings as 1 | 2,
        over: row.over,
        bucket: row.bucket as PredictionBucket,
        actualRuns: row.actualRuns,
        points: row.points,
        status: row.status as PredictionRecord['status'],
        createdAt: row.createdAt.toISOString(),
      }));
    }
    return Array.from(this.predictions.values())
      .filter((p) => p.userId === userId && p.matchId === matchId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 20);
  }

  private scoreOverPredictions(
    matchId: string,
    loop: number,
    innings: 1 | 2,
    over: number,
    actualRuns: number
  ): PredictionRecord[] {
    const updated: PredictionRecord[] = [];
    for (const pred of this.predictions.values()) {
      if (
        pred.matchId === matchId &&
        pred.loop === loop &&
        pred.innings === innings &&
        pred.over === over &&
        pred.status === 'pending'
      ) {
        pred.actualRuns = actualRuns;
        pred.points = computePredictionPoints(pred.bucket, actualRuns);
        pred.status = 'scored';
        updated.push({ ...pred });
      }
    }
    return updated;
  }

  async getLeaderboard(matchId: string, viewerUserId?: string): Promise<LeaderboardPayload> {
    const stats = new Map<
      string,
      { userId: string; userName: string; points: number; exactHits: number; nearHits: number; predictions: number }
    >();

    if (db) {
      const rows = await db.select({
        userId: usersTable.id,
        userName: usersTable.name,
        points: sql<number>`coalesce(sum(${predictionsTable.points}), 0)::int`,
        exactHits: sql<number>`count(*) filter (where ${predictionsTable.points} = 10)::int`,
        nearHits: sql<number>`count(*) filter (where ${predictionsTable.points} = 3)::int`,
        predictions: sql<number>`count(*)::int`,
      }).from(predictionsTable)
        .innerJoin(usersTable, eq(predictionsTable.userId, usersTable.id))
        .where(and(eq(predictionsTable.matchId, matchId), eq(predictionsTable.status, 'scored')))
        .groupBy(usersTable.id, usersTable.name);
      for (const row of rows) stats.set(row.userId, row);
    } else {
      for (const pred of this.predictions.values()) {
        if (pred.matchId !== matchId || pred.status !== 'scored') continue;
        const entry = stats.get(pred.userId) ?? {
          userId: pred.userId,
          userName: pred.userName,
          points: 0,
          exactHits: 0,
          nearHits: 0,
          predictions: 0,
        };
        const pts = pred.points ?? 0;
        entry.points += pts;
        entry.predictions += 1;
        if (pts === 10) entry.exactHits += 1;
        else if (pts === 3) entry.nearHits += 1;
        stats.set(pred.userId, entry);
      }
    }

    const sorted: LeaderboardEntry[] = Array.from(stats.values())
      .sort(
        (a, b) =>
          b.points - a.points ||
          b.exactHits - a.exactHits ||
          a.userName.localeCompare(b.userName)
      )
      .map((item, idx) => ({
        rank: idx + 1,
        ...item,
      }));

    const yourRank = viewerUserId
      ? sorted.find((e) => e.userId === viewerUserId) ?? null
      : null;

    return {
      entries: sorted.slice(0, 50),
      yourRank,
    };
  }

  /**
   * Sliding window rate limit: 5 messages per 10 seconds per user.
   * Blocked attempts count too!
   */
  async checkAndRecordChatRateLimit(userId: string): Promise<{ allowed: boolean; retryAfterSec: number }> {
    if (redis) {
      const now = Date.now();
      if (redis.status === 'wait') await redis.connect();
      const script = `
        local now = tonumber(ARGV[1])
        local window = tonumber(ARGV[2])
        local maximum = tonumber(ARGV[3])
        redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
        local count = redis.call('ZCARD', KEYS[1])
        redis.call('ZADD', KEYS[1], now, ARGV[4])
        redis.call('PEXPIRE', KEYS[1], window)
        if count >= maximum then
          local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
          local retry = math.max(1, math.ceil((tonumber(oldest[2]) + window - now) / 1000))
          return {0, retry}
        end
        return {1, 0}
      `;
      const [allowed, retryAfterSec] = await redis.eval(
        script, 1, `chat:rate:${userId}`, now, RATE_LIMIT_WINDOW_MS,
        RATE_LIMIT_MAX, crypto.randomUUID()
      ) as [number, number];
      return { allowed: allowed === 1, retryAfterSec };
    }

    const now = Date.now();
    const history = (this.rateLimitBuckets.get(userId) ?? []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    history.push(now);
    this.rateLimitBuckets.set(userId, history);

    if (history.length > RATE_LIMIT_MAX) {
      const oldest = history[0];
      const retryAfterSec = Math.max(
        1,
        Math.ceil((RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000)
      );
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  async addChatMessage(
    matchId: string,
    user: PublicUser,
    text: string
  ): Promise<ChatMessageRecord> {
    const runtime = this.matches.get(matchId);
    if (!runtime) throw new StoreError(404, 'MATCH_NOT_FOUND', 'Match not found.');
    const msg: ChatMessageRecord = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      matchId,
      userId: user.id,
      userName: user.name,
      text: text.trim(),
      createdAt: new Date().toISOString(),
    };
    if (db) {
      await db.insert(chatTable).values({
        id: msg.id,
        matchId: msg.matchId,
        userId: msg.userId,
        text: msg.text,
        createdAt: new Date(msg.createdAt),
      });
    }
    runtime.chatMessages.push(msg);
    if (runtime.chatMessages.length > 200) {
      runtime.chatMessages.shift();
    }
    return msg;
  }
}

export const store = new MatchStore();
