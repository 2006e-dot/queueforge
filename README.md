# QueueForge

QueueForge is a multi-tenant job queue and scheduler with a live React dashboard and MongoDB as its only data store.

**Live demo:** https://queueforge-api-74xq.onrender.com · [API docs](https://queueforge-api-74xq.onrender.com/docs/) · [Health check](https://queueforge-api-74xq.onrender.com/api/health)

> Hosted on Render's free plan, so the first request after 15 minutes of inactivity can take up to a minute while the service wakes up.

![QueueForge dashboard walkthrough](docs/demo.gif)

The demo workspace opens when you visit the app. Sign up to create projects and run real jobs. Follow the [deployment guide](docs/deployment.md) to deploy your own instance.

## Run locally

From the project root with Docker Engine and Docker Compose available:

```bash
docker compose up --build -d
docker compose ps
docker compose logs -f api worker
```

Open [the dashboard](http://localhost:4000), [Swagger UI](http://localhost:4000/docs/), or [the health check](http://localhost:4000/api/health). Create an account, create a project, save its API key, then create a queue and enqueue a job.

For development, use Node.js 22, npm, and Python 3.12. On Windows, install the agent dependencies inside the workspace:

```powershell
$env:PIP_CACHE_DIR = "$PWD\.tooling\pip-cache"
python -m venv .tooling\agent-venv
.\.tooling\agent-venv\Scripts\python.exe -m pip install -r apps/backend/agent/requirements.txt
```

On macOS or Linux, create the same virtual environment with `python3 -m venv .tooling/agent-venv` and run `.tooling/agent-venv/bin/python -m pip install -r apps/backend/agent/requirements.txt`. The backend finds this environment automatically. Configure `AGENT_PYTHON` for a different interpreter.

For a persistent development MongoDB instance:

```bash
docker compose up -d mongo mongo-init
npm ci
npm run dev
```

For a disposable local workspace without Docker, run `npm ci` and `npm run dev:local`. This starts a MongoDB replica set under `.tooling` and removes its data when the session ends. Use the Docker workflow for data that should persist.

Vite serves the dashboard on port 5173 and proxies API calls to port 4000. Environment overrides are documented in [.env.example](.env.example). Node dependencies and the npm cache stay inside the checkout.

## Architecture

The React app is in [apps/frontend](apps/frontend), the Express API and Python agent are in [apps/backend](apps/backend), and the Node worker is in [apps/worker](apps/worker).


```mermaid
flowchart LR
  Browser["React dashboard"] <-->|HTTP and SSE| API["Express API"]
  Client["API client"] -->|Project key and job payload| API
  API <--> Mongo[("MongoDB 8 replica set")]
  API <-->|Private process pipe| Agent["Python LangGraph agent"]
  Agent <--> Mongo
  Worker["Worker, scheduler, and reaper"] <--> Mongo
  Worker --> Handlers["Built-in handlers"]
```

- Isolated projects with hashed enqueue keys and rotating, HTTP-only refresh cookies.
- Atomic priority claims, delayed jobs, expiring leases, heartbeats, retries with jitter, and dead-letter replay.
- Queue pause and resume, shared concurrency limits, and a MongoDB token bucket.
- Transactional UTC cron schedules and queue-scoped idempotency keys.
- Live queue counts, cursor-paginated jobs, an attempt timeline, and hourly throughput and failure rate.
- OpenAPI documentation, an authenticated Prometheus endpoint, and a multi-process load test.

## Queue Operations Agent

Sign in and open **Dead letter ? Investigate**. Choose a dead-letter job, ask a question, and review the diagnosis and its links to the source jobs and attempts. Approve one extra attempt or decline. A paused queue or a job whose status changed blocks approval. The panel tracks the worker's result.

The [Python LangGraph workflow](apps/backend/agent/workflow.py) runs as a private child process of the Express backend. It saves its checkpoints in the current MongoDB database for up to seven days of inactivity. You can reopen the latest investigation for each project in the same browser tab. In disposable local development, the database lasts for the running session.

To enable model-guided investigation, set `GROQ_API_KEY` in the API environment and restart the API. Local development reads the root `.env`. Render uses the API service's environment variables. `GROQ_MODEL` defaults to `openai/gpt-oss-20b`. The agent sends the question and sanitized evidence summaries to Groq, so keep secrets out of questions. Without a key or when Groq is unavailable, local rules produce an evidence summary. The model can inspect bounded evidence, and the API owns the replay approval.

## Enqueue a job

After creating a queue called `reports`, set `QUEUEFORGE_API_KEY` in your shell and send:

```bash
curl http://localhost:4000/api/v1/queues/reports/jobs \
  -H "X-API-Key: $QUEUEFORGE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"type":"generate-report","payload":{"report":"weekly-summary","rows":[1,2,3]},"priority":5,"idempotencyKey":"weekly-summary-001"}'
```

A new job returns HTTP 201. Reusing the key in the same queue returns HTTP 200 with the original job ID. The five job types are `send-email`, `webhook`, `generate-report`, `resize-image`, and `custom-webhook`. Email and image resizing are mock handlers. Webhook jobs require an HTTPS destination on the worker's `WEBHOOK_ALLOWED_HOSTS` list. Custom webhook jobs also accept a `method` of `POST`, `PUT`, or `PATCH`.

## Verification and benchmark

```bash
npm run lint
npm test
npm run build
npm run bench -- 600 4
npm run indexes
```

| Jobs | Worker processes | Completed | Duplicate attempts | Lost jobs | Jobs/sec |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 600 | 4 | 600 | 0 | 0 | 31.7 |

The [load test report](docs/load-test.md) records the environment and the before-and-after query plan. The integration suite includes a killed-worker recovery test and concurrent claims, enqueue, and scheduler tests. GitHub Actions runs lint, tests, and the build when you push.

## Trade-offs

Delivery is at least once. A crash after a handler performs a side effect can cause a second attempt. Handlers and webhook receivers should deduplicate by job ID. Cron uses UTC and coalesces missed occurrences into one job. Logs are retained for 30 days, and the activity chart uses the current terminal state of retained jobs.

See [architecture](docs/architecture.md), [design decisions](docs/decisions.md), and [deployment](docs/deployment.md).
"# queueforge" 
