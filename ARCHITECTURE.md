# Architecture

Krikbuzz Live is a browser-based cricket match centre backed by a TypeScript API and a deterministic match simulator. The displayed matches are generated from bundled scripts; the service does not ingest real-world fixtures or live cricket feeds.

## System diagram

The main deployment has a web/API process and one simulator process. Docker Compose and the paid Render configuration keep these processes separate. The free Render configuration puts both roles in one web process.

```mermaid
flowchart LR
  Browser[React browser client] <-->|HTTP and WebSocket| Edge[ Caddy in Compose or Render HTTPS ]
  Edge <--> Web[Express API and WebSocket hub]
  Web <--> PG[(PostgreSQL)]
  Web <--> Redis[(Redis-compatible service)]
  Worker[Simulator worker] --> PG
  Worker --> Redis
  Redis --> Web
  Web -. optional questions and moderation .-> Gemini[Gemini API]
  Worker -. optional commentary and summaries .-> Gemini
```

`Redis -> Web` represents pub/sub delivery: each web process subscribes to the shared channel and forwards events to its own connected browsers. In the free Render configuration, the web process also owns the simulator timer; there is only one web process.

## Runtime components

### Browser client

The React client loads a complete match snapshot over HTTP, then opens a WebSocket for updates. It keeps the last received ball sequence and reconnects with that sequence so the server can replay missed deliveries. The client derives presentation such as scorecards and the current over from typed server data; scoring rules live in `src/shared` so both sides use the same definitions.

### API and application store

`server/server.ts` serves the built client and JSON API from one origin. Zod validates request bodies. Authentication middleware reads a signed bearer token and attaches the user to protected requests. User passwords are hashed with Argon2id. Signup creates fan accounts; an administrator is seeded from `ADMIN_EMAIL` and `ADMIN_PASSCODE` at startup.

`server/store.ts` owns match runtimes and application operations. Each runtime contains the latest score cursor, current loop and innings, seeded random generator state, and recent balls. PostgreSQL is the persistent source used to restore that runtime after a process restart. The store also keeps hot state in memory to serve frequent match reads efficiently.

### Simulator

`server/simulator.ts` advances each unpaused match on its configured 2.5-second tick. The seeded random generator makes the bundled scripts repeatable. Sequence numbers keep increasing when a new match loop begins, even though the score starts over.

In a split deployment, the worker claims a PostgreSQL lease, renews it every five seconds, and stops its timers if it loses the lease. The web process does not simulate balls. Admin actions are sent from web to worker over Redis request/reply channels.

In a single-process deployment, `PROCESS_ROLE` is unset or `all`; that process serves HTTP/WebSockets and runs the simulator. This is how the current free Render Blueprint is configured.

### PostgreSQL

PostgreSQL stores durable application records and match snapshots. On startup, the store restores the saved cursor and RNG state, then loads recent ball history. If a match has no saved row, the seeded match is inserted. Ball history is pruned to roughly 24 hours and capped at 35,000 records per match.

### Redis

Redis has three cross-process jobs:

- WebSocket event fan-out between web processes.
- A shared sliding-window chat limit of five messages per user per ten seconds.
- A shared daily counter for optional Gemini calls.

If Redis is not configured in a non-production development process, the hub and limits use local process state. Production startup requires both PostgreSQL and Redis.

### Optional Gemini integration

Gemini does not decide cricket scores. Score, scorecards, prediction points, and innings highlights come from server-side rules and stored ball facts. Gemini can word cached commentary and summaries, route unsupported natural-language questions to a fixed set of supported intents, and provide an additional chat moderation pass. Calls are bounded by `AI_DAILY_CALL_LIMIT`; templates and local rules keep core match features available without Gemini.

## Delivery and realtime flow

```mermaid
sequenceDiagram
  participant Sim as Simulator
  participant Store as Store
  participant DB as PostgreSQL
  participant Bus as Redis pub/sub
  participant Hub as WebSocket hub
  participant Client as Browser

  Sim->>Store: Generate next delivery and updated cursor
  Store->>DB: Lock worker lease and match row
  Store->>DB: Insert ball, snapshot, and any completed-over results
  DB-->>Store: Commit transaction
  Store->>Bus: Publish ball event
  Bus->>Hub: Deliver event to each web process
  Hub->>Client: Broadcast to connected match clients
```

The simulator publishes only after the database transaction commits. The transaction checks that the worker still owns its lease, locks the match row, stores the ball and match snapshot together, and scores predictions when an over ends. If persistence fails, the worker reloads the saved state before trying another delivery.

For reconnects, a WebSocket client sends its last `seq` in `/ws?matchId=demo&since=<seq>`. The hub registers the connection and buffers live messages, replays stored balls after that sequence, flushes the buffer without duplicate ball sequences, and then switches to live delivery. Slow clients are disconnected and can catch up after reconnecting.

## Data model

```mermaid
erDiagram
  USERS ||--o{ PREDICTIONS : submits
  USERS ||--o{ CHAT_MESSAGES : writes
  MATCHES ||--o{ BALLS : contains
  MATCHES ||--o{ PREDICTIONS : receives
  MATCHES ||--o{ CHAT_MESSAGES : has
  MATCHES ||--o{ INNINGS_SUMMARIES : produces
  USERS {
    varchar id PK
    varchar email UK
    text password_hash
    varchar name
    varchar role
    timestamptz created_at
  }
  MATCHES {
    varchar id PK
    jsonb teams
    varchar status
    integer current_loop
    integer innings
    integer latest_seq
    jsonb state
  }
  BALLS {
    varchar match_id PK, FK
    integer seq PK
    integer loop
    integer innings
    integer over
    integer ball
    jsonb record
    timestamptz created_at
  }
  PREDICTIONS {
    varchar id UK
    varchar user_id FK
    varchar match_id FK
    integer loop
    integer innings
    integer over
    varchar bucket
    integer actual_runs
    integer points
    varchar status
  }
  CHAT_MESSAGES {
    varchar id PK
    varchar match_id FK
    varchar user_id FK
    varchar text
    timestamptz created_at
  }
  COMMENTARY {
    varchar facts_hash PK
    text text
    varchar source
  }
  INNINGS_SUMMARIES {
    serial id PK
    varchar match_id FK
    integer loop
    integer innings
    jsonb highlights
  }
  WORKER_LEASES {
    varchar name PK
    varchar owner_id
    timestamptz expires_at
    timestamptz updated_at
  }
```

Important constraints and storage choices:

- A ball is uniquely identified by `(match_id, seq)`. Its complete record is stored as JSONB, alongside indexed fields used for replay and match queries.
- Match `state` stores the runtime cursor and RNG state needed to resume the simulation; `teams` is JSONB.
- A user can make one prediction per match, loop, innings, and over. PostgreSQL has a unique index for this identity.
- An innings summary is unique per match, loop, and innings. Commentary is cached by a hash of the ball facts, so identical facts can reuse a line.
- `worker_leases` has one row named `match-simulator`; its expiry allows another worker to take over after a failure.

## Deployment modes and trade-offs

| Mode | Process layout | Persistence | Main trade-off |
| --- | --- | --- | --- |
| Docker Compose | Caddy, web/API, simulator worker, migration job, PostgreSQL, Redis | PostgreSQL and Redis use named Docker volumes | Full local stack; the host must remain powered on for public access. |
| Render free (`render.yaml`) | One web service runs API, WebSocket hub, and simulator | Free Render PostgreSQL and Key Value services | No charge, but free-service sleep/cold starts and free database limits can interrupt continuity. |
| Render paid (`render-paid.yaml`) | Separate web/API and simulator worker plus PostgreSQL and Key Value | Managed persistent services | Independent worker and web lifecycles; incurs provider charges. |

The single-process free layout avoids a paid worker and does not need Redis fan-out across web instances, but it still uses PostgreSQL for records and Redis for rate limits and pub/sub. The free database is subject to Render’s free-plan expiration and storage limits. See [Render’s free instance limits](https://render.com/docs/free). The free web service can also sleep when idle, so it is suitable for a demo rather than a continuously running live match.

The split layout costs more, but isolates simulation work from HTTP traffic and permits multiple web processes. That layout depends on the PostgreSQL lease and Redis fan-out; those services must be reachable and healthy for normal production startup.

## Main code locations

| Path | Responsibility |
| --- | --- |
| `src/shared/scoring.ts` | Delivery application, scorecards, run ranges, and prediction points |
| `src/shared/scripts.ts` | Bundled match scripts and seeded delivery generation |
| `src/shared/askParser.ts` | Rule-based match question parsing and answer intents |
| `server/server.ts` | HTTP routes, auth middleware, static client, and process startup |
| `server/store.ts` | Runtime state, database reads/writes, predictions, and chat persistence |
| `server/simulator.ts` | Simulator lifecycle, worker lease, delivery tick, and admin commands |
| `server/wsHub.ts` | WebSocket subscriptions, replay, buffering, and broadcast |
| `server/ai.ts` | Gemini calls, response checks, and template fallbacks |
| `server/db/schema.ts` | Drizzle schema for PostgreSQL tables and indexes |
| `docker-compose.yml` | Local multi-service topology |
| `render.yaml` / `render-paid.yaml` | Free and paid Render topologies |
