# Krikbuzz Live

Krikbuzz Live is a live cricket match centre with a seeded simulator, scorecards, over predictions, fan chat, match questions, and administrator controls.

## Run locally with Docker

Prerequisites: Docker Engine with the Compose plugin.

```sh
cp .env.example .env
openssl rand -hex 32
# Paste the output into .env as JWT_SECRET=<output>
docker compose up --build
```

Open `http://localhost:3000`. Compose runs a one-shot migration service, the API/WebSocket service, a separate simulator worker, PostgreSQL, Redis, and Caddy. Gemini is optional; without `GEMINI_API_KEY`, commentary uses templates, Ask uses its rule parser, and chat moderation uses its local filter. Stop with `Ctrl+C`; `docker compose down` removes containers and keeps database volumes.

To share a temporary public link from a machine that can reach the app, leave Compose running and run `ngrok http 3000` in another terminal. Use the HTTPS forwarding URL printed by ngrok. The URL is temporary and only works while ngrok and the Compose stack are running. For a permanent public deployment, run this Compose stack on an internet-facing VPS and point a domain to it; Caddy can then provide HTTPS for that domain.

## Always-on Render deployment

`render.yaml` defines the production web service, simulator worker, PostgreSQL, and private Redis-compatible Key Value service in Singapore. The web and worker use paid always-on plans; the free web tier can spin down and is not suitable for a continuously live match. Render provides the public HTTPS URL, so Caddy is not needed there.

1. Push this project to a GitHub repository.
2. In Render, create a Blueprint from that repository and review the plan and monthly charges before deploying.
3. Set `ADMIN_EMAIL` and `ADMIN_PASSCODE` when prompted. `GEMINI_API_KEY` is optional and can be added to both app services later.
4. Wait for the web service health check at `/api/health` to pass, then share its `onrender.com` URL.

For frontend/API development without Docker, install dependencies and run `npm run dev`. PostgreSQL and Redis health checks are enabled when `DATABASE_URL` and `REDIS_URL` are set.

## Environment

- `PORT`: HTTP port (default `3000`).
- `DATABASE_URL` and `REDIS_URL`: service URLs when running outside Compose.
- `POSTGRES_PASSWORD` and `HTTP_PORT`: Compose database password and public port.
- `JWT_SECRET`: set a unique random value of at least 32 characters. Generate one with `openssl rand -hex 32`; the production server rejects the example placeholder.
- `ADMIN_EMAIL` and `ADMIN_PASSCODE`: set both to seed the administrator account. The role cannot be assigned through signup or an API request.
- `GEMINI_API_KEY`: optional Gemini key for commentary, Ask intent routing, and chat moderation.
- `AI_DAILY_CALL_LIMIT`: shared daily cap for Gemini calls (default `100`).

## Commands

- `npm run dev`: start the API, WebSocket hub, simulator, and Vite client.
- `npm run lint`: run the TypeScript check.
- `npm run build`: build the client and bundled server.
- `npm start`: start the production server after building.
- `npm run db:generate`: generate a migration after changing the Drizzle schema.
- `npm run db:migrate`: apply migrations to `DATABASE_URL`.

Users, match snapshots, ball history, predictions, chat, commentary cache, and innings summaries are persisted in PostgreSQL. Each delivery and match snapshot commit together before broadcast. Redis provides the shared chat rate limit and WebSocket fan-out; a PostgreSQL lease prevents duplicate simulator workers. Admin actions travel from the API to the active worker through Redis.
