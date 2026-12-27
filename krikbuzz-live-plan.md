# Krikbuzz Live: build plan

A real-time match centre a fan can keep open for a whole match. This plan covers architecture, the hard problems, design, build order and testing.

## 1. What decides success

| Risk | Why it matters | Answer |
|---|---|---|
| AI quota | A ball every 3 s is 28,800 balls a day, far beyond free LLM limits | Pre-generate and cache commentary (section 7) |
| Wrong score | One bad rule breaks trust | One pure scoring function, heavily tested |
| Missed balls on reconnect | Core requirement M3 | Buffer live, replay from the database, then flush |
| Late predictions | Unfair leaderboard | Lock check in the same transaction as the over state |
| Looping match | `seq` must keep rising while the score resets | Separate `seq` from match loop, innings and over |

## 2. Stack

| Layer | Choice | Reason |
|---|---|---|
| Language | TypeScript throughout | Shared types and scoring code |
| Web | Next.js, CSS variables, CSS Modules | Mobile-first, good loading behaviour, PWA support |
| API and hub | Node, Express, `ws`, Zod | Small and easy to test |
| Database | Postgres, Drizzle | Transactions and unique constraints do the locking |
| Pub/sub | Redis | Fan-out across instances, shared rate limits |
| LLM | Gemini primary, Groq fallback, templates last | The app keeps working with no LLM |
| Run | Docker Compose with Caddy in front | One origin for `/`, `/api` and `/ws` |

## 3. Architecture

```mermaid
flowchart LR
  Fan[Web client] --> Proxy[Caddy]
  Proxy --> Web[Next.js]
  Proxy --> API1[API + WS hub 1]
  Proxy --> API2[API + WS hub 2]
  Worker[Worker: simulator, scoring, AI jobs] --> DB[(Postgres)]
  Worker --> Redis[(Redis)]
  Redis --> API1
  Redis --> API2
  API1 --> DB
  API2 --> DB
  API1 --> LLM[LLM providers]
  API2 --> LLM
  Worker --> LLM
```

One worker runs the simulator, so two API instances never produce duplicate balls. A database lock stops a second worker from taking over by accident.

**The path of a ball**

1. The worker builds the next delivery.
2. In one transaction it assigns `seq`, stores the ball, updates match state and scores any finished over.
3. After commit it publishes to Redis.
4. Each hub sends it to its connected fans.
5. Commentary arrives from cache with the ball, or follows as a separate message. The feed never waits for it.

## 4. Data model

| Table | Key fields |
|---|---|
| `users` | id, email (unique), password_hash, name, role |
| `matches` | id, teams, status, current_loop, innings, over |
| `balls` | match_id + seq (unique), loop, innings, over, ball, batter, non_striker, bowler, runs_bat, extra_type, runs_extra, wicket_type, player_out |
| `commentary` | facts_hash (unique), text, source (`llm` or `template`) |
| `predictions` | user_id, match_id, loop, innings, over, bucket, points. Unique on all but bucket and points |
| `chat_messages` | id, match_id, user_id, text, created_at |
| `innings_summaries` | match_id, loop, innings, highlights |

Scorecards and the leaderboard are derived from these, with a cache if measurement shows it is needed.

## 5. API contract

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /api/health` | none | `{ "status": "ok" }` |
| `POST /api/auth/signup`, `login` | none | Returns `{ token, user }`. Signup always creates a fan. 409 for a used email |
| `GET /api/matches` | none | Includes the `demo` match |
| `GET /api/matches/:id/balls?since=` | none | Every ball with `seq` greater than `since` |
| `WS /ws?matchId=&since=` | none | Public, read-only |
| `POST .../predictions` | fan | 409 if locked or already made |
| `GET .../leaderboard` | none | Top 50, plus your rank if signed in |
| `POST .../chat` | fan | 422 abuse, 429 rate limit |
| `POST .../ask` | fan | `{ answer }` |
| `POST .../simulate` | admin | 403 for fans. Actions: force a wicket, six or new loop |

- The admin account is seeded from environment variables. No request can set a role.
- Passwords are hashed with argon2id. Tokens are JWTs with an expiry.
- Errors share one shape: `{ "error": { "code", "message" } }`.

**WebSocket messages:** `ball` (the only type carrying a new `seq` in the feed), `commentary`, `chat`, `prediction_result`, `leaderboard`, `summary`. Each ball includes the score after it, so the client never drifts.

## 6. The hard rules

### Scoring

- Wides and no-balls add runs but are not legal balls.
- Byes and leg byes count for the team, not the batter. Byes and leg byes are not charged to the bowler.
- A run out is not credited to the bowler.
- Strike rotates on odd runs run and at the end of an over.
- Run rate is `runs × 6 / legal balls`, and 0 before the first legal ball.
- A match is 20 overs a side. An innings also ends at 10 wickets or when the target is passed.

### Simulator

- Seeded and repeatable: three fictional match scripts in rotation.
- Ticks every 2.5 s to stay safely inside the 3 s requirement, with no pause at innings breaks or between matches.
- A loop lasts roughly 10 minutes. `seq` never resets.
- Ball history is kept for at least 24 hours (about 35,000 balls), then pruned.

### Predictions

- Open for the next over of the current innings. Over 1 of the next innings is also open, since there is no break.
- The over locks when its first delivery is created, including a wide or no-ball.
- The server alone decides the lock. The UI countdown is only a hint.
- Over runs include extras. 10 points for the exact bucket, 3 for a neighbouring one.
- An over that never starts is void. A started over that ends early is scored on its runs.

### Reconnect

1. Register the socket and buffer incoming live balls.
2. Read all balls after `since` and send them in order.
3. Flush the buffer, skipping any `seq` already sent.
4. Switch to live.

The client also watches for gaps in `seq` and fetches `/balls?since=` if it sees one. It reconnects with exponential backoff and random jitter. Slow sockets are disconnected so they cannot hold up others, and then catch up on return.

## 7. AI

### Quota

Free tiers are small. Groq's [rate limits page](https://console.groq.com/docs/rate-limits) lists 100 requests a day for its main text models (checked 22 December 2026). Third-party reports put Gemini Flash-Lite at about [500 a day](https://www.scriptbyai.com/gemini-api-free-tier-limits/). Confirm both in your own consoles before building.

### Commentary

- Generate lines for the three scripts in batches of about 25 balls: roughly 30 calls in total, once.
- The prompt receives ball data only. Each line is keyed by a hash of those facts.
- Reject a line that contains a number or player name missing from its ball, or that is too long.
- A forced or new ball uses a live call if quota allows, otherwise a template.
- Every ball therefore has a line, even with the LLM switched off.

### Ask the match

The model never does arithmetic and never writes numbers.

1. A rule-based parser matches common questions.
2. If it cannot, the LLM picks one query from a fixed list and its arguments.
3. The server runs that query against stored balls for the current loop.
4. A server template writes the answer from the result.

Supported: score, run rate, top scorer, a batter's figures, a bowler's figures, wickets, boundaries, partnership, last over, target and required rate. Anything else (forecasts, past seasons, opinions) gets a clear refusal that lists what can be asked.

### Chat moderation

- Order: rate limit, length check, local word and pattern filter (English and Hinglish, including spaced or symbol spellings), then LLM check with a 1.5 s timeout.
- Nothing is broadcast until it passes. Abuse returns 422.
- If the LLM is unavailable, the local filter decides. This favours keeping chat alive and will miss subtler abuse.
- Rate limit: a sliding window of 5 messages per 10 seconds per user, held in Redis. Blocked messages count too.

### Innings summary (G2)

When an innings ends, the server picks three highlights from the data. The LLM only words them, under the same number check, with a template fallback.

## 8. Design

**Idea:** a scorebook that fills itself. The one memorable element is the **over strip**: six slots that fill ball by ball, with extras squeezed in between, and your prediction shown against the running total. Everything around it stays quiet.

### Tokens

| Role | Light | Dark |
|---|---|---|
| Background | `#FFFFFF` | `#0F1A2B` |
| Surface | `#F1F4F3` | `#18263B` |
| Text | `#14213D` | `#EDF1F7` |
| Primary (turf) | `#0B6E4F` | `#4CC49A` |
| Wicket (cherry) | `#B3202A` | `#FF7A80` |
| Six and points (marigold, fill only) | `#E8A100` | `#F2B632` |

- **Type:** Archivo variable only. Narrow widths with tabular figures for scores, normal width for reading. Scale 13, 16, 20, 28, 48.
- **Spacing:** multiples of 4 px. Dividers and whitespace separate content, not boxes.
- **Motion:** the new ball drops into its slot, a wicket flashes the score band once, a sent message settles into place. All off under reduced motion.

### Layout

```
Mobile                      Desktop (1024 px and up)
+------------------------+  +----------------------------------------+
| Teams        Connected |  | Score band and over strip              |
| 142/4  (16.2)  RR 8.69 |  +------------+---------------+-----------+
| [4][1][W][ ][ ][ ]     |  | Scorecard  | Ball by ball  | Predict   |
+------------------------+  |            | and summaries | Leaders   |
| Active tab             |  |            |               | Chat, Ask |
|                        |  |            |               |           |
+------------------------+  +------------+---------------+-----------+
| Live Predict Chat Ask  |
+------------------------+
```

Tablet uses two columns: feed on the left, a tabbed panel on the right. The scorecard is a section of the Live tab on mobile, and the leaderboard sits under Predict.

**Screens:** match list, match centre, sign up and log in, admin controls, not found. Guests can watch; signing in is asked for only when they predict, chat or ask.

### States

| Area | Loading | Empty | Error | Success |
|---|---|---|---|---|
| Feed | Row skeletons | "Waiting for the first ball" | "Reconnecting", last score kept | Missed balls caught up |
| Predict | Disabled buttons | "Pick a range for over 8" | "Over 8 is locked" | "Saved", then points |
| Chat | Skeletons | "Start the conversation" | Reason shown, draft kept | Message appears |
| Ask | "Checking the scorebook" | Example questions | Retry button | Answer |
| Leaderboard | Skeletons | "No points yet" | Retry button | Your row highlighted |

### Accessibility and speed

- Real buttons, labelled inputs, visible focus, 44 px touch targets, keyboard-operable tabs.
- Screen readers announce wickets, boundaries and over ends politely, not every ball. Users can change this.
- Colour is never the only signal: ball slots also carry text (W, 4, 6, Wd).
- WCAG AA contrast in both themes.
- Long lists are virtualised. Targets: largest contentful paint under 2.5 s on a mid-range phone, little layout shift.

## 9. Repository

```
apps/web         Next.js client
apps/api         REST and WebSocket hub
apps/worker      Simulator, over scoring, AI jobs
packages/core    Types, scoring rules, schemas
tests/           Contract, end-to-end, load
docker-compose.yml, Caddyfile, .env.example, README.md
```

## 10. Build order

| Phase | Work | Done when |
|---|---|---|
| 0. Setup | Monorepo, Compose, migrations, health, CI | A clean checkout starts with one command |
| 1. Auth (M1) | Signup, login, roles, admin seed | A fan gets 403 on `simulate` |
| 2. Scoring and simulator (M2) | Core rules, worker, balls endpoint | Unit tests pass and totals match a replay |
| 3. Realtime (M3, G1) | Hub, Redis, catch-up | Reconnect under load has no gaps or duplicates across 2 instances |
| 4. Web live view (M7) | Design tokens, score, over strip, feed, states | Usable at 360, 768 and 1280 px |
| 5. Predictions (M4) | Locking, scoring, leaderboard | Lock race test passes |
| 6. Chat (M5) | Realtime, rate limit, moderation | 422 and 429 behave as specified |
| 7. AI (M6, G2) | Commentary cache, Ask, summaries | Works with the LLM off; answers match the database |
| 8. Bonus | Offline scorecard PWA, wicket push, voice Ask | Each works or is hidden where unsupported |
| 9. Ship | Accessibility and load passes, README, deploy | Contract tests pass against the live URL |

Phases 0 to 7 come before any bonus work.

**Bonus notes:** the offline scorecard shows its last update time. Push uses Web Push with VAPID keys and is opt-in; with a 2.5 s simulator it needs a per-user frequency cap. Voice uses the browser's Web Speech API, with typing always available.

## 11. Testing

- **Unit:** scoring edge cases (wides, no-balls, all out, chase), points, rate limit, moderation filter.
- **Contract:** every endpoint and status code, plus WebSocket ordering and `since`.
- **Realtime:** kill and restore connections mid-over; assert a continuous `seq`.
- **Latency:** 1,000 then 5,000 simulated fans; publish-to-receive p99 under 1 s.
- **AI:** compare Ask answers with direct queries; test refusals and provider failure.
- **UI:** end-to-end happy path, keyboard-only run, automated accessibility scan.

**On "millions of fans":** this build will not prove that scale. Hubs hold no lasting state, so more instances can be added. The load test gives the real per-instance figure. At very large scale, chat would need sharded rooms and sampling, and catch-up reads would need caching.

## 12. Assumptions to confirm

1. Overs are numbered from 1 in the API.
2. "3 for the next one" means either neighbouring bucket, not only the higher one.
3. A prediction cannot be changed once submitted.
4. Reading scores and the WebSocket feed needs no login.
5. The test suite has a way to receive admin credentials, or only checks that fans are refused.
6. The body of `simulate` is ours to define.
7. Teams and players are fictional.
