import crypto from 'crypto';
import { computeOverRuns } from '../src/shared/scoring.ts';
import { MatchMeta, SimulateAction } from '../src/shared/types.ts';
import { generateCommentaryLine, generateInningsSummary } from './ai.ts';
import { MatchRuntime, store } from './store.ts';
import { wsHub } from './wsHub.ts';
import { redis } from './redis.ts';

interface SimulatorCommand {
  requestId: string;
  replyChannel: string;
  matchId: string;
  action: SimulateAction;
}

interface SimulatorCommandResult {
  requestId: string;
  result?: { match: MatchMeta; startedNewLoopFrom?: number };
  error?: string;
}

class MatchSimulator {
  private timers = new Map<string, NodeJS.Timeout>();
  private inFlight = new Set<string>();
  private readonly ownerId = `worker_${process.pid}_${crypto.randomUUID()}`;
  private needsReload = false;
  private running = false;
  private active = false;
  private leaseTimer: NodeJS.Timeout | null = null;
  private commandSubscriber: ReturnType<NonNullable<typeof redis>['duplicate']> | null = null;

  async start() {
    if (this.running) return;
    this.running = true;
    await this.refreshLease();
    this.leaseTimer = setInterval(() => void this.refreshLease(), 5_000);
  }

  private async refreshLease() {
    if (!this.running) return;
    try {
      const acquired = await store.acquireSimulatorLease(this.ownerId);
      if (!this.running) {
        if (acquired) await store.releaseSimulatorLease(this.ownerId);
        return;
      }
      if (acquired && !this.active) {
        await store.refreshPersistentState();
        await this.subscribeToCommands();
        this.active = true;
        for (const matchId of store.listMatchIds()) {
          const runtime = store.getMatch(matchId);
          if (runtime) this.scheduleMatch(runtime);
        }
        void store.prewarmCommentaryCache().catch((error) => {
          console.error('Commentary cache warmup failed.', error);
        });
      } else if (!acquired && this.active) {
        this.active = false;
        this.stopTimers();
        await this.stopCommandSubscription();
      }
    } catch (error) {
      this.active = false;
      this.stopTimers();
      await this.stopCommandSubscription();
      console.error('Simulator lease refresh failed; simulator paused.', error);
    }
  }

  private stopTimers() {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
  }

  isActive() {
    return this.active;
  }

  async performAdminAction(matchId: string, action: SimulateAction) {
    if (this.active) return this.applyAdminAction(matchId, action);
    return this.requestAdminAction(matchId, action);
  }

  private async applyAdminAction(matchId: string, action: SimulateAction) {
    const runtime = store.getMatch(matchId);
    if (!runtime) throw new Error('Match not found.');
    if (!this.active) throw new Error('Simulator worker is not active.');
    if (action === 'toggle_pause') {
      runtime.paused = !runtime.paused;
      try {
        await store.persistMatchState(runtime);
      } catch (error) {
        runtime.paused = !runtime.paused;
        throw error;
      }
      const match = store.getMatchMeta(runtime);
      wsHub.broadcast(runtime.id, { type: 'match_meta', matchId: runtime.id, match });
      return { match };
    }
    if (action === 'new_loop') {
      const priorLoop = runtime.currentLoop;
      store.startNewLoop(runtime);
      if (!(await this.stepMatch(runtime))) throw new Error('Unable to start the next match loop.');
      return { match: store.getMatchMeta(runtime), startedNewLoopFrom: priorLoop };
    }
    const forcedMap = { force_wicket: 'wicket', force_six: 'six', force_four: 'four' } as const;
    if (!(await this.stepMatch(runtime, forcedMap[action]))) throw new Error('Unable to apply simulation action.');
    return { match: store.getMatchMeta(runtime) };
  }

  private async subscribeToCommands() {
    if (!redis || this.commandSubscriber) return;
    this.commandSubscriber = redis.duplicate();
    this.commandSubscriber.on('message', (_channel, payload) => {
      void this.handleCommand(payload);
    });
    await this.commandSubscriber.connect();
    await this.commandSubscriber.subscribe('krikbuzz:simulator:commands');
  }

  private async handleCommand(payload: string) {
    if (!redis || !this.active) return;
    let command: SimulatorCommand;
    try {
      command = JSON.parse(payload) as SimulatorCommand;
    } catch {
      return;
    }
    if (!command.requestId || !command.replyChannel || !command.matchId) return;
    const response: SimulatorCommandResult = { requestId: command.requestId };
    try {
      response.result = await this.applyAdminAction(command.matchId, command.action);
    } catch (error) {
      response.error = error instanceof Error ? error.message : 'Simulation action failed.';
    }
    await redis.publish(command.replyChannel, JSON.stringify(response));
  }

  private async requestAdminAction(matchId: string, action: SimulateAction) {
    if (!redis) throw new Error('Simulator worker is unavailable.');
    if (redis.status === 'wait') await redis.connect();
    const requestId = crypto.randomUUID();
    const replyChannel = `krikbuzz:simulator:reply:${requestId}`;
    const subscriber = redis.duplicate();
    await subscriber.connect();
    try {
      await subscriber.subscribe(replyChannel);
      const responsePromise = new Promise<SimulatorCommandResult>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Simulator worker did not respond.')), 8_000);
        subscriber.on('message', (_channel, payload) => {
          try {
            const response = JSON.parse(payload) as SimulatorCommandResult;
            if (response.requestId !== requestId) return;
            clearTimeout(timeout);
            resolve(response);
          } catch {
            // Ignore malformed command responses.
          }
        });
      });
      await redis.publish('krikbuzz:simulator:commands', JSON.stringify({
        requestId, replyChannel, matchId, action,
      } satisfies SimulatorCommand));
      const response = await responsePromise;
      if (response.error) throw new Error(response.error);
      if (!response.result) throw new Error('Simulator worker returned no result.');
      return response.result;
    } finally {
      await subscriber.quit();
    }
  }

  private async stopCommandSubscription() {
    if (!this.commandSubscriber) return;
    const subscriber = this.commandSubscriber;
    this.commandSubscriber = null;
    await subscriber.quit();
  }

  private scheduleMatch(runtime: MatchRuntime) {
    if (this.timers.has(runtime.id)) {
      clearInterval(this.timers.get(runtime.id)!);
    }
    const timer = setInterval(() => {
      if (this.active && !runtime.paused) void this.stepMatch(runtime);
    }, runtime.tickMs);
    this.timers.set(runtime.id, timer);
  }

  async stepMatch(runtime: MatchRuntime, forced?: 'wicket' | 'six' | 'four'): Promise<boolean> {
    if (!this.active || this.inFlight.has(runtime.id)) return false;
    this.inFlight.add(runtime.id);
    try {
      // After a failed write, memory is ahead of the database: reload before continuing
      if (this.needsReload) {
        await store.refreshPersistentState();
        this.needsReload = false;
      }
      const result = store.recordNextBall(runtime, forced);
      const persisted = await store.persistDelivery(runtime, result.ball, this.ownerId);

      // Broadcast only after the delivery and match snapshot commit together.
      wsHub.broadcast(runtime.id, {
        type: 'ball',
        seq: result.ball.seq,
        matchId: runtime.id,
        ball: result.ball,
        match: result.match,
        scorecards: store.getScorecards(runtime),
      });

      const scoredPredictions = persisted.predictions.length > 0
        ? persisted.predictions
        : result.scoredOver?.results ?? [];
      if (scoredPredictions.length > 0) {
        const actualRuns = result.scoredOver?.actualRuns ?? computeOverRuns(runtime.balls.filter((item) =>
          item.loop === result.ball.loop && item.innings === result.ball.innings && item.over === result.ball.over
        ));
        wsHub.broadcast(runtime.id, {
          type: 'prediction_result',
          matchId: runtime.id,
          results: scoredPredictions,
          loop: result.ball.loop,
          innings: result.ball.innings,
          over: result.ball.over,
          actualRuns,
        });
        wsHub.broadcast(runtime.id, {
          type: 'leaderboard',
          matchId: runtime.id,
          leaderboard: await store.getLeaderboard(runtime.id),
        });
      }

      if (persisted.summary) {
        wsHub.broadcast(runtime.id, {
          type: 'summary', matchId: runtime.id, summary: persisted.summary,
        });
        void generateInningsSummary(persisted.summary).then(async (text) => {
          if (text === persisted.summary?.text) return;
          await store.updateSummaryText(persisted.summary!, text);
          wsHub.broadcast(runtime.id, {
            type: 'summary',
            matchId: runtime.id,
            summary: { ...persisted.summary!, text },
          });
        }).catch((error) => console.error('Could not generate innings summary.', error));
      }

      if (result.needsAiCommentary) {
        const { ball } = result;
        void generateCommentaryLine(ball).then((gen) => {
          return store.setCachedCommentary(ball.factsHash, gen.text, gen.source).then(async () => {
          if (gen.source === 'llm') {
            await store.applyCommentaryToBall(runtime.id, ball.seq, gen.text, gen.source);
            wsHub.broadcast(runtime.id, {
              type: 'commentary', matchId: runtime.id, seq: ball.seq,
              text: gen.text, source: gen.source,
            });
          }
          });
        }).catch((error) => console.error('Could not cache generated commentary.', error));
      }
      return true;
    } catch (error) {
      this.needsReload = true;
      console.error(`Could not persist delivery for ${runtime.id}; retrying on the next tick.`, error);
      return false;
    } finally {
      this.inFlight.delete(runtime.id);
    }
  }

  async stop() {
    this.stopTimers();
    if (this.leaseTimer) clearInterval(this.leaseTimer);
    this.leaseTimer = null;
    const heldLease = this.active;
    this.running = false;
    this.active = false;
    await this.stopCommandSubscription();
    if (heldLease) await store.releaseSimulatorLease(this.ownerId);
  }
}

export const simulator = new MatchSimulator();
