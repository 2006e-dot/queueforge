# Design decisions

## MongoDB and atomic claims

A MongoDB replica set gives the API and worker a shared durable store. The claim's selector includes the original queued state and uses an atomic update. Separate reads and writes would allow two workers to read the same queued job. The queue update inside the transaction forces contenders for the same concurrency budget to serialize even when trying to claim different jobs.

The queue document becomes a write hotspot at high throughput. A higher-scale deployment could partition work and scheduler scans by queue ID, then distribute independent queues across MongoDB shards. Redis can offer lower-latency queue primitives at higher throughput. QueueForge trades that specialization for a single operational datastore with transactions and a durable job history.

## At-least-once execution

Leases use expiry times so a crash cannot strand a slot forever. Heartbeats keep long-running attempts active. Each attempt has a separate fencing token, even when the worker ID is reused. Recovery and old completions can race safely inside MongoDB.

A handler can finish an external action and crash before recording completion. A subsequent attempt can repeat that action. The webhook handlers pass the job ID in the `Idempotency-Key` header so receivers can deduplicate. The runtime expects synchronized clocks across worker hosts.

## Retry policy

Failures wait for a randomized delay between half and all of the capped exponential backoff. Jitter spreads retries after a dependency outage. Lease expiry consumes an attempt and can move an exhausted job to dead letter. Pausing a queue blocks new leases while current attempts can finish.

## Polling and live updates

Workers poll independently for dispatch, delayed work, expired leases and cron. The database remains the source of truth after restarts. A change stream could reduce polling overhead when there is little work, with periodic reconciliation still needed for timers and expiry. The SSE snapshot poller runs per connected dashboard and is suited to modest operator traffic. A production fleet could share snapshots per project or fan out changes from a common feed.

## Schedule recovery

A scheduler transaction advances the cursor and inserts a job with a deterministic queue-scoped key. The cursor is matched against its original value so simultaneous scheduler instances cannot both commit a fire. After downtime, overdue occurrences coalesce into one job and scheduling resumes at the next UTC fire time.

## Pagination and observability

Cursor pagination uses the newest job's creation time and ID as a compound boundary. As data grows, it avoids the cost of scanning and discarding increasingly large offsets. Search matches queue name, job type, idempotency key or a complete job ID. Large deployments would benefit from a dedicated search index.

Hourly metrics count terminal completions and dead jobs among retained records. The failure rate is dead divided by completed plus dead for the same interval. Replaying or deleting a job can change prior dashboard totals. The Prometheus route exports current states as gauges. A separate append-only analytics stream would preserve every historical job transition.

## Dependency failures

MongoDB issues prevent new claims until connectivity returns. Workers back off when polling throws. A worker whose lease expires cannot overwrite a replacement attempt. Clients can safely retry enqueue calls by reusing their original idempotency keys. Deleting a job removes its original key, so clients with long retry windows should retain jobs for at least that window.

Webhook targets must match operator-configured HTTPS hostnames. The worker resolves and pins public IPv4 addresses for the request and leaves redirects unfollowed. Email and image resizing are simulated.
