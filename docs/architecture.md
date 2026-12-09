# Architecture

The API, worker and React dashboard live in the `apps/backend`, `apps/worker`, and `apps/frontend` npm workspaces. The Python LangGraph agent lives in `apps/backend/agent` and uses the API's private process pipe. Shared Zod contracts define valid job input, and the shared server modules contain the MongoDB models and queue operations. The application uses a replica set because changes across jobs, queue counters, attempt logs, and schedule cursors need transactions.

## Job lifecycle

```mermaid
stateDiagram-v2
  [*] --> Scheduled
  [*] --> Queued
  Scheduled --> Queued: runAt reached
  Queued --> Active: atomic claim
  Active --> Completed
  Active --> Failed: attempts remain
  Failed --> Queued: backoff elapsed
  Active --> Queued: lease expired
  Active --> Dead: attempts exhausted
  Dead --> Queued: operator replay
  Scheduled --> Cancelled
  Queued --> Cancelled
  Failed --> Cancelled
  Cancelled --> Queued: operator retry
```

1. The API validates and enqueues a job. Delayed work starts as scheduled.
2. A worker reads the queue inside a transaction, checks the pause flag, calculates available rate tokens and checks concurrency. A single sorted `findOneAndUpdate` claims one queued job. The transaction reserves the queue slot and token, then writes an attempt-start log.
3. A heartbeat periodically extends the lease. Completion, heartbeat, and lease recovery filter on the attempt's unique lease token. Completion or recovery releases the slot once.
4. A handler failure enters the retry state until its delay elapses. Exhausted jobs enter the dead-letter queue. Operator replay adds a new attempt allowance and preserves prior attempt logs.
5. A scheduler claims a due schedule by its prior cursor and writes the generated job in the same transaction. Another scheduler with the old cursor cannot fire it again.

## Data and access

| Collection | Purpose |
| --- | --- |
| `users`, `sessions` | User credentials and expiring hashed refresh tokens |
| `projects` | Owner scope and hashed enqueue API key |
| `queues` | Settings, active count, token bucket and refill timestamp |
| `jobs` | Queue ID, job data, state, retry policy and lease |
| `jobLogs` | Timestamped attempt history and operator events |
| `schedules` | Queue ID, job template and next UTC fire time |

The API checks project ownership on every dashboard route. Queue and job access follow the project's queue IDs. Project keys authorize the public enqueue endpoint for a single project. The Prometheus endpoint is opt-in and accepts a separate bearer token.

The dashboard fetches an initial snapshot and reads Server-Sent Events with bearer authentication. The API sends changes to counts, hourly totals and recent jobs, and keeps quiet connections open with heartbeat comments. Job lists and details refresh independently. The app and API use one origin when deployed.

## Indexes

| Index | Use |
| --- | --- |
| `{queueId:1,status:1,priority:-1,runAt:1,_id:1}` | Equality on queue and state, ordered candidate selection, tie-breaking |
| `{queueId:1,idempotencyKey:1}`, unique, partial | Concurrent deduplication for jobs with a key |
| `{lockExpiresAt:1}`, partial on active | Find expired leases among currently active jobs |
| `{status:1,runAt:1}` | Promote scheduled and retrying work |
| `{queueId:1,createdAt:-1,_id:-1}` | Stable newest-first cursor pagination within a queue |
| `{queueId:1,finishedAt:1}` | Restrict hourly activity scans |
| `{enabled:1,nextRunAt:1}` | Find schedules that are due |
| `jobLogs.ts`, TTL | Expire logs after 30 days |

See the [load test report](load-test.md) for measured query-plan evidence.
