import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import { createServer } from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import {
  buildAskAnswer,
  parseAskRuleBased,
} from '../src/shared/askParser.ts';
import { checkLocalModeration } from '../src/shared/moderation.ts';
import {
  MatchStatePayload,
  PredictionBucket,
  PublicUser,
} from '../src/shared/types.ts';
import { moderateChatWithGemini, routeAskWithGemini } from './ai.ts';
import { simulator } from './simulator.ts';
import { StoreError, store } from './store.ts';
import { wsHub } from './wsHub.ts';
import { checkDatabase, closeDatabase } from './db/client.ts';
import { checkRedis, closeRedis } from './redis.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isProd = process.env.NODE_ENV === 'production';

interface AuthedRequest extends Request {
  user?: PublicUser;
}

function sendError(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } });
}

function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

function attachUser(req: AuthedRequest, _res: Response, next: NextFunction) {
  const token = extractBearer(req);
  if (token) {
    const user = store.verifyToken(token);
    if (user) req.user = user;
  }
  next();
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    sendError(res, 401, 'UNAUTHORIZED', 'Please sign in to continue.');
    return;
  }
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    sendError(res, 401, 'UNAUTHORIZED', 'Admin sign-in is required.');
    return;
  }
  if (req.user.role !== 'admin') {
    sendError(res, 403, 'FORBIDDEN', 'Admin privileges are required.');
    return;
  }
  next();
}

const signupSchema = z.object({
  email: z.string().email('Enter a valid email address.'),
  password: z.string().min(6, 'Password must be at least 6 characters.'),
  name: z.string().trim().min(2, 'Enter a display name (2+ characters).').max(40),
});

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address.'),
  password: z.string().min(1, 'Enter your password.'),
});

const predictionSchema = z.object({
  loop: z.number().int().positive().optional(),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1).max(20),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const chatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty.').max(280, 'Messages must be 280 characters or fewer.'),
});

const askSchema = z.object({
  question: z.string().trim().min(2, 'Enter a question about the match.').max(240),
});

const simulateSchema = z.object({
  action: z.enum(['force_wicket', 'force_six', 'force_four', 'new_loop', 'toggle_pause']),
});

async function start() {
  if (isProd && (!process.env.DATABASE_URL || !process.env.REDIS_URL)) {
    throw new Error('DATABASE_URL and REDIS_URL are required in production.');
  }
  await store.initialize();
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  app.use(attachUser);

  // Health
  app.get('/api/health', async (_req, res) => {
    const configured = Boolean(process.env.DATABASE_URL || process.env.REDIS_URL);
    if (configured) {
      try {
        if (!process.env.DATABASE_URL || !process.env.REDIS_URL) throw new Error('Missing service configuration');
        await Promise.all([checkDatabase(), checkRedis()]);
      } catch {
        sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'A required service is unavailable.');
        return;
      }
    }
    res.json({ status: 'ok' });
  });

  // Auth
  app.post('/api/auth/signup', async (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid input.');
      return;
    }
    try {
      const result = await store.signup(
        parsed.data.email,
        parsed.data.password,
        parsed.data.name
      );
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof StoreError) {
        sendError(res, err.status, err.code, err.message);
        return;
      }
      sendError(res, 500, 'INTERNAL_ERROR', 'Unable to create account.');
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid input.');
      return;
    }
    try {
      const result = await store.login(parsed.data.email, parsed.data.password);
      res.json(result);
    } catch (err) {
      if (err instanceof StoreError) {
        sendError(res, err.status, err.code, err.message);
        return;
      }
      sendError(res, 500, 'INTERNAL_ERROR', 'Unable to sign in.');
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  // Matches
  app.get('/api/matches', (_req, res) => {
    const matches = store
      .listMatchIds()
      .map((id) => store.getMatch(id)!)
      .map((runtime) => store.getMatchMeta(runtime));
    res.json({ matches });
  });

  app.get('/api/matches/:id/state', async (req: AuthedRequest, res) => {
    const runtime = store.getMatch(req.params.id);
    if (!runtime) {
      sendError(res, 404, 'MATCH_NOT_FOUND', 'Match not found.');
      return;
    }
    const match = store.getMatchMeta(runtime);
    const loopBalls = store.getLoopBalls(runtime, runtime.currentLoop);
    const currentOverBalls = loopBalls.filter(
      (b) =>
        b.innings === runtime.currentInnings && b.over === match.currentOver
    );
    const payload: MatchStatePayload = {
      match,
      recentBalls: loopBalls.slice(-48).reverse(),
      currentOverBalls,
      scorecards: store.getScorecards(runtime),
      leaderboard: await store.getLeaderboard(runtime.id, req.user?.id),
      chatMessages: runtime.chatMessages.slice(-60),
      summaries: store.getInningsSummaries(runtime.id, runtime.currentLoop),
      updatedAt: new Date().toISOString(),
    };
    res.json(payload);
  });

  app.get('/api/matches/:id/balls', (req, res) => {
    const sinceRaw = req.query.since;
    const since =
      typeof sinceRaw === 'string' ? Math.max(0, Number.parseInt(sinceRaw, 10) || 0) : 0;
    try {
      const balls = store.getBallsSince(req.params.id, since);
      res.json({ balls });
    } catch (err) {
      if (err instanceof StoreError) {
        sendError(res, err.status, err.code, err.message);
        return;
      }
      sendError(res, 500, 'INTERNAL_ERROR', 'Unable to load deliveries.');
    }
  });

  // Predictions
  app.get('/api/matches/:id/predictions/me', requireAuth, async (req: AuthedRequest, res) => {
    const predictions = await store.getUserPredictions(req.user!.id, req.params.id);
    res.json({ predictions });
  });

  app.post('/api/matches/:id/predictions', requireAuth, async (req: AuthedRequest, res) => {
    const parsed = predictionSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid prediction.');
      return;
    }
    // The contract sends only {innings, over, bucket}, so work out the loop here
    const runtime = store.getMatch(req.params.id);
    const next = runtime ? store.getNextPredictOver(runtime) : null;
    const loop =
      parsed.data.loop ??
      (next && next.innings === parsed.data.innings && next.over === parsed.data.over
        ? next.loop
        : runtime?.currentLoop ?? 1);
    try {
      const pred = await store.createPrediction(
        req.user!,
        req.params.id,
        loop,
        parsed.data.innings,
        parsed.data.over,
        parsed.data.bucket as PredictionBucket
      );
      res.status(201).json({ prediction: pred });
    } catch (err) {
      if (err instanceof StoreError) {
        sendError(res, err.status, err.code, err.message);
        return;
      }
      sendError(res, 500, 'INTERNAL_ERROR', 'Unable to save prediction.');
    }
  });

  // Leaderboard
  app.get('/api/matches/:id/leaderboard', async (req: AuthedRequest, res) => {
    if (!store.getMatch(req.params.id)) {
      sendError(res, 404, 'MATCH_NOT_FOUND', 'Match not found.');
      return;
    }
    res.json(await store.getLeaderboard(req.params.id, req.user?.id));
  });

  // Chat (rate limit -> length check -> local filter -> Gemini 1.5s moderation)
  app.post('/api/matches/:id/chat', requireAuth, async (req: AuthedRequest, res) => {
    const matchId = req.params.id;
    if (!store.getMatch(matchId)) {
      sendError(res, 404, 'MATCH_NOT_FOUND', 'Match not found.');
      return;
    }

    // Rate limit first (blocked messages count too!)
    let rl;
    try {
      rl = await store.checkAndRecordChatRateLimit(req.user!.id);
    } catch {
      sendError(res, 503, 'RATE_LIMIT_UNAVAILABLE', 'Chat is temporarily unavailable.');
      return;
    }
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      sendError(
        res,
        429,
        'RATE_LIMITED',
        `You are sending messages too fast. Try again in ${rl.retryAfterSec}s.`
      );
      return;
    }

    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 422, 'INVALID_MESSAGE', parsed.error.issues[0]?.message ?? 'Message rejected.');
      return;
    }

    const text = parsed.data.text;

    const localMod = checkLocalModeration(text);
    if (!localMod.allowed) {
      sendError(res, 422, 'MODERATION_BLOCKED', localMod.reason ?? 'Message blocked by moderation.');
      return;
    }

    const aiMod = await moderateChatWithGemini(text);
    if (aiMod && !aiMod.allowed) {
      sendError(res, 422, 'MODERATION_BLOCKED', aiMod.reason ?? 'Message blocked by moderation.');
      return;
    }

    let message;
    try {
      message = await store.addChatMessage(matchId, req.user!, text);
    } catch {
      sendError(res, 503, 'CHAT_UNAVAILABLE', 'Unable to save your message right now.');
      return;
    }
    wsHub.broadcast(matchId, { type: 'chat', matchId, message });
    res.status(201).json({ message });
  });

  // Ask the Match (rule parser first -> Gemini router -> server template answer)
  app.post('/api/matches/:id/ask', requireAuth, async (req: AuthedRequest, res) => {
    const runtime = store.getMatch(req.params.id);
    if (!runtime) {
      sendError(res, 404, 'MATCH_NOT_FOUND', 'Match not found.');
      return;
    }

    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Enter a valid question.');
      return;
    }

    const match = store.getMatchMeta(runtime);
    const allPlayers = [...match.teams[0].players, ...match.teams[1].players];
    const loopBalls = store.getLoopBalls(runtime, runtime.currentLoop);
    const scorecards = store.getScorecards(runtime);

    let intentResult = parseAskRuleBased(parsed.data.question, allPlayers);
    let source: 'rules' | 'llm_routed' | 'refusal' = 'rules';

    if (!intentResult) {
      const routed = await routeAskWithGemini(parsed.data.question, allPlayers);
      if (routed) {
        intentResult = routed;
        source = 'llm_routed';
      } else {
        intentResult = { intent: 'unsupported' };
        source = 'refusal';
      }
    }

    if (intentResult.intent === 'unsupported') {
      source = 'refusal';
    }

    const answer = buildAskAnswer(
      intentResult.intent,
      intentResult.playerName,
      match,
      scorecards,
      loopBalls
    );

    res.json({
      intent: intentResult.intent,
      playerName: intentResult.playerName,
      answer,
      source,
    });
  });

  // Admin simulate endpoint
  app.post('/api/matches/:id/simulate', requireAdmin, async (req: AuthedRequest, res) => {
    const runtime = store.getMatch(req.params.id);
    if (!runtime) {
      sendError(res, 404, 'MATCH_NOT_FOUND', 'Match not found.');
      return;
    }
    const parsed = simulateSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid simulation action.');
      return;
    }

    try {
      res.json(await simulator.performAdminAction(runtime.id, parsed.data.action));
    } catch (error) {
      sendError(res, 503, 'SIMULATOR_UNAVAILABLE', error instanceof Error ? error.message : 'Simulator action failed.');
    }
  });

  // Unknown API route
  app.use('/api/*', (_req, res) => {
    sendError(res, 404, 'NOT_FOUND', 'API endpoint not found.');
  });

  const server = createServer(app);
  await wsHub.attach(server);
  const processRole = process.env.PROCESS_ROLE ?? 'all';
  if (processRole !== 'web') await simulator.start();

  if (!isProd) {
    // Serve a WebSocket-free /@vite/client shim so Vite 8 does not attempt
    // to open an HMR socket to port 24678 inside the proxied preview iframe.
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(`
const sheets = new Map();
export function updateStyle(id, content) {
  let style = sheets.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheets.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheets.get(id);
  if (style) {
    style.remove();
    sheets.delete(id);
  }
}
export function createHotContext() {
  const ctx = {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
  return ctx;
}
export function injectQuery(url, queryToInject) {
  if (!url || (!url.startsWith('.') && !url.startsWith('/'))) return url;
  const sep = url.includes('?') ? '&' : '?';
  return url + sep + queryToInject;
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, '../dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  if (processRole !== 'worker') {
    server.listen(port, '0.0.0.0', () => {
      console.log(`Krikbuzz Live listening on http://localhost:${port}`);
    });
  } else {
    console.log('Krikbuzz simulator worker started.');
  }

  const shutdown = () => {
    void simulator.stop().finally(() => {
      wsHub.close();
      const closeDependencies = () => {
        void Promise.all([closeDatabase(), closeRedis()]).finally(() => process.exit(0));
      };
      if (server.listening) server.close(closeDependencies);
      else closeDependencies();
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
