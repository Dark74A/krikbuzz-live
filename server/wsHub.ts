import { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { WsMessage } from '../src/shared/types.ts';
import { store } from './store.ts';
import { redis } from './redis.ts';

interface ClientConn {
  ws: WebSocket;
  matchId: string;
  isAlive: boolean;
  replaying: boolean;
  buffer: WsMessage[];
  sentSeqs: Set<number>;
}

const MAX_BUFFERED_BYTES = 256 * 1024;

class WsHub {
  private wss: WebSocketServer | null = null;
  private clients = new Set<ClientConn>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private subscriber: ReturnType<NonNullable<typeof redis>['duplicate']> | null = null;

  async attach(server: HttpServer) {
    this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: { threshold: 1024 } });

    if (redis) {
      this.subscriber = redis.duplicate();
      this.subscriber.on('message', (channel, payload) => {
        if (channel !== 'krikbuzz:ws') return;
        try {
          const message = JSON.parse(payload) as WsMessage;
          store.applyRemoteMessage(message);
          this.broadcastLocal(message.matchId, message);
        } catch {
          // Ignore malformed messages from Redis; each event is validated at its source.
        }
      });
      await this.subscriber.connect();
      await this.subscriber.subscribe('krikbuzz:ws');
    }

    server.on('upgrade', (req, socket, head) => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (url.pathname !== '/ws') {
          return;
        }
        this.wss?.handleUpgrade(req, socket, head, (ws) => {
          this.wss?.emit('connection', ws, req);
        });
      } catch {
        socket.destroy();
      }
    });

    this.wss.on('connection', (ws, req) => {
      try {
        const url = new URL(req.url ?? '/ws', 'http://localhost');
        const matchId = url.searchParams.get('matchId') ?? 'demo';
        const sinceRaw = url.searchParams.get('since');
        const since = sinceRaw !== null ? Math.max(0, Number.parseInt(sinceRaw, 10) || 0) : null;

        if (!store.getMatch(matchId)) {
          ws.close(4004, 'Match not found');
          return;
        }

        const conn: ClientConn = {
          ws,
          matchId,
          isAlive: true,
          replaying: true,
          buffer: [],
          sentSeqs: new Set(),
        };

        // Step 1: register socket immediately and buffer live messages while replaying
        this.clients.add(conn);

        ws.on('pong', () => {
          conn.isAlive = true;
        });

        ws.on('close', () => {
          this.clients.delete(conn);
        });

        ws.on('error', () => {
          this.clients.delete(conn);
        });

        // Step 2: replay missed balls after `since` in strict order
        const runtime = store.getMatch(matchId)!;
        const meta = store.getMatchMeta(runtime);
        this.sendRaw(conn, { type: 'match_meta', matchId, match: meta });

        if (since !== null) {
          const missed = store.getBallsSince(matchId, since);
          for (const [index, ball] of missed.entries()) {
            if (!conn.sentSeqs.has(ball.seq)) {
              // Scorecards are large, so only the newest replayed ball carries them
              this.sendRaw(conn, {
                type: 'ball', seq: ball.seq, matchId, ball, match: meta,
                scorecards: index === missed.length - 1 ? store.getScorecards(runtime) : undefined,
              }, true);
              conn.sentSeqs.add(ball.seq);
            }
          }
        }

        // Step 3: flush buffered live messages, skipping any seq already sent
        for (const msg of conn.buffer) {
          if (msg.type === 'ball') {
            if (conn.sentSeqs.has(msg.ball.seq)) continue;
            conn.sentSeqs.add(msg.ball.seq);
          }
          this.sendRaw(conn, msg);
        }
        conn.buffer = [];

        // Step 4: switch to live mode (trim sentSeqs memory over time)
        conn.replaying = false;
        if (conn.sentSeqs.size > 500) {
          conn.sentSeqs.clear();
        }
      } catch {
        ws.close(1011, 'Connection error');
      }
    });

    this.heartbeatTimer = setInterval(() => {
      for (const conn of this.clients) {
        if (!conn.isAlive) {
          conn.ws.terminate();
          this.clients.delete(conn);
          continue;
        }
        conn.isAlive = false;
        conn.ws.ping();
      }
    }, 30_000);
  }

  private sendRaw(conn: ClientConn, msg: WsMessage, replay = false) {
    if (conn.ws.readyState !== WebSocket.OPEN) return;
    // Disconnect slow consumers so they catch up on reconnect instead of blocking others
    if (!replay && conn.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      conn.ws.terminate();
      this.clients.delete(conn);
      return;
    }
    try {
      conn.ws.send(JSON.stringify(msg));
    } catch {
      this.clients.delete(conn);
    }
  }

  broadcast(matchId: string, msg: WsMessage) {
    if (redis) {
      void (async () => {
        if (redis.status === 'wait') await redis.connect();
        await redis.publish('krikbuzz:ws', JSON.stringify(msg));
      })().catch((error) => {
        console.error('Redis WebSocket publish failed.', error);
        this.broadcastLocal(matchId, msg);
      });
      return;
    }
    this.broadcastLocal(matchId, msg);
  }

  private broadcastLocal(matchId: string, msg: WsMessage) {
    for (const conn of this.clients) {
      if (conn.matchId !== matchId) continue;
      if (conn.replaying) {
        conn.buffer.push(msg);
      } else {
        this.sendRaw(conn, msg);
      }
    }
  }

  close() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.wss?.close();
    if (this.subscriber) {
      void this.subscriber.quit();
      this.subscriber = null;
    }
  }
}

export const wsHub = new WsHub();
