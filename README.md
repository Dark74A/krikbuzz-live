# Krikbuzz Live

Krikbuzz Live is a responsive cricket match centre with a ball-by-ball feed, scorecards, over predictions, fan chat, and match questions. Its bundled match scripts run in a simulator; the app does not connect to real-world fixtures or live cricket data.

## Features

- **Live scorebook:** score, run rate, over strip, ball feed, batting and bowling scorecards, and innings summaries.
- **Live updates:** WebSockets carry deliveries and match changes. Reconnecting clients replay missed balls in sequence.
- **Over predictions:** signed-in fans predict one of three run ranges (0–5, 6–10, 11+) for an over. An over locks when its first delivery begins; exact predictions score 10 points and adjacent ranges score 3.
- **Fan accounts and leaderboard:** email/password sign-in, persisted predictions, and match leaderboard.
- **Fan chat:** rate-limited and moderated before messages are broadcast.
- **Ask the match:** ask about the current scorebook, including score, run rate, players, wickets, boundaries, partnerships, and target.
- **Admin controls:** pause or resume the simulator, force a four, six, or wicket, and start a new match loop.
- **Optional Gemini features:** cached commentary, question routing, and extra chat moderation. Local rules and template commentary keep the app usable without an API key.
- **Accessible responsive UI:** light and dark themes, phone and desktop layouts, and configurable screen-reader announcements.

## Architecture

| Part | Technology | Responsibility |
| --- | --- | --- |
| Client | React, TypeScript, Vite, Tailwind CSS | Match centre and responsive UI |
| API | Node.js, Express, Zod | Authentication and match APIs |
| Realtime | WebSocket (`ws`) and Redis pub/sub | Live fan-out and catch-up |
| Simulator | Separate Node.js worker | Generates deliveries and scores completed overs |
| Database | PostgreSQL and Drizzle ORM | Users, match state, balls, predictions, chat, and summaries |
| Local proxy | Caddy | Routes the app through one local HTTP origin |

Each delivery and its match snapshot are stored in one PostgreSQL transaction before clients receive the event. Redis carries updates across API instances and coordinates shared rate limits. A PostgreSQL lease ensures only one worker simulates matches at a time.

## Run with Docker Compose

### Requirements

- Docker Engine and the Docker Compose plugin
- OpenSSL, to generate the production JWT secret

### Start

```sh
cp .env.example .env
openssl rand -hex 32
```

Put the generated value in `.env` as `JWT_SECRET`. Set a unique `POSTGRES_PASSWORD` too. To enable administrator controls, set both `ADMIN_EMAIL` and `ADMIN_PASSCODE`. Keep `.env` private; it is excluded from Git.

Build and start the stack:

```sh
docker compose up --build -d
docker compose ps
curl -i http://localhost:3000/api/health
```

Open <http://localhost:3000>. Follow app logs with:

```sh
docker compose logs -f web worker
```

The stack contains PostgreSQL, Redis, a one-shot migration service, the web/API service, the simulator worker, and Caddy. `docker compose down` stops the stack and keeps named database volumes. `docker compose down -v` also deletes those volumes and their data.

## Development

Requirements: Node.js 22 and npm. The API needs PostgreSQL and Redis when running against persistent services.

```sh
npm ci
npm run db:migrate
npm run dev
```

Configure `DATABASE_URL` and `REDIS_URL` in `.env` for services reachable from the host. The development server serves the client and API on port 3000 by default.

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `JWT_SECRET` | Yes in production | Unique random signing secret; use at least 32 characters. Generate with `openssl rand -hex 32`. |
| `DATABASE_URL` | Yes in production | PostgreSQL connection URL. Compose sets this for containers. |
| `REDIS_URL` | Yes in production | Redis-compatible connection URL. Compose sets this for containers. |
| `ADMIN_EMAIL` | Optional | Set with `ADMIN_PASSCODE` to seed or update the admin account at startup. |
| `ADMIN_PASSCODE` | Optional | Admin password; store it only in a secret manager or local `.env`. |
| `GEMINI_API_KEY` | No | Enables Gemini-assisted wording, question routing, and chat moderation. |
| `AI_DAILY_CALL_LIMIT` | No | Shared daily Gemini call limit; defaults to `100`. |
| `PORT` | No | HTTP port; defaults to `3000`. |
| `POSTGRES_PASSWORD` | Compose | Password for the local PostgreSQL role. Use the same value for the lifetime of an existing database volume. |
| `HTTP_PORT` | Compose | Host port exposed by Caddy; defaults to `3000`. |

Without `GEMINI_API_KEY`, commentary uses templates, Ask uses its rule parser, and chat uses local moderation. The admin role cannot be assigned through signup or a public API request. Passwords use Argon2id, and signed auth tokens expire after 24 hours.

## API overview

All JSON API routes are under `/api`. Protected routes use `Authorization: Bearer <token>`. Errors use `{ "error": { "code": "...", "message": "..." } }`.

| Method | Route | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Health check, including configured database and Redis checks |
| `POST` | `/api/auth/signup` | Public | Create a fan account |
| `POST` | `/api/auth/login` | Public | Sign in and receive a token |
| `GET` | `/api/auth/me` | Signed in | Read the current user |
| `GET` | `/api/matches` | Public | List matches |
| `GET` | `/api/matches/:id/state` | Public | Current score, recent balls, scorecards, chat, summaries, and leaderboard |
| `GET` | `/api/matches/:id/balls?since=:seq` | Public | Load balls after a sequence number |
| `GET` | `/api/matches/:id/leaderboard` | Public | Read leaderboard |
| `GET` | `/api/matches/:id/predictions/me` | Signed in | Read your predictions |
| `POST` | `/api/matches/:id/predictions` | Signed in | Predict a run range for an over |
| `POST` | `/api/matches/:id/chat` | Signed in | Send a moderated chat message |
| `POST` | `/api/matches/:id/ask` | Signed in | Ask a question about the current match |
| `POST` | `/api/matches/:id/simulate` | Admin | Control the simulator |

The WebSocket endpoint is `/ws?matchId=demo&since=<seq>`. It sends `match_meta`, `ball`, `commentary`, `chat`, `summary`, `prediction_result`, and `leaderboard` events.

## Always-on deployment

The included [`render.yaml`](render.yaml) defines a Render web service, simulator worker, PostgreSQL database, and private Redis-compatible Key Value service. It selects paid always-on compute; review the current plan and charges before creating the Blueprint. Render supplies the public HTTPS URL, so Caddy is only needed for the Compose deployment.

1. Push the project to a GitHub repository. Do not add `.env`.
2. In Render, create a Blueprint from the repository and review the resources and charges.
3. Set `ADMIN_EMAIL` and `ADMIN_PASSCODE` when prompted. Add `GEMINI_API_KEY` to both app services if desired.
4. Wait for `/api/health` to pass, then use the web service's `onrender.com` URL.

## Project commands

```sh
npm test       # scoring and moderation tests
npm run lint   # TypeScript typecheck
npm run build  # production client and server build
npm run db:generate  # generate a migration after changing the schema
npm run db:migrate   # apply migrations to DATABASE_URL
```

