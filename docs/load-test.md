# Load test and index measurements

Measured on December 9, 2026 on a Windows workstation with Node.js 22.22.0 and MongoDB 8.2.1. The test launches a disposable, single-node MongoDB replica set and starts independent Node worker processes. All workers contend for one queue.

```bash
npm run bench -- 600 4
npm run indexes
```

## Multi-process run

| Jobs submitted | Processes | Jobs completed | Duplicate attempts | Lost jobs | Elapsed | Jobs/sec |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 600 | 4 | 600 | 0 | 0 | 18.92 s | 31.7 |

The timer starts after enqueue and worker startup. Each worker calls the production claim and completion functions and simulates 4 ms of handler work. Duplicate attempts are the count of attempt-start logs beyond the distinct IDs in those logs. Lost jobs are the difference between jobs submitted and jobs completed. This run measures local contention without injected failures or external services.

The crash integration test takes a separate approach. It starts a worker in another process, waits for its claim, kills the process, and verifies that the reaper releases the slot and a replacement completes the same job on attempt two.

## Claim index

A dataset of 30,000 synthetic jobs spans 12 queues. The query selects one due queued job from a specific queue and sorts by priority descending, then by due time and ID ascending. These figures are from MongoDB `explain('executionStats')` using the same query with a natural scan hint and with the compound-index hint.

| Query plan | Returned | Documents examined | Index keys examined | Reported execution time |
| --- | ---: | ---: | ---: | ---: |
| Collection scan | 1 | 30,000 | 0 | 35 ms |
| `queue_claim` compound index | 1 | 1 | 1 | 0 ms |

MongoDB reports execution time at millisecond resolution, so `0 ms` indicates a sub-millisecond result. The result demonstrates the query plan on this dataset. Throughput and selectivity will vary with job status, priority distribution, MongoDB topology and handler latency.

## Résumé bullets using this run

- Built a multi-tenant MERN job queue with atomic priority claims, lease recovery, retry backoff and idempotent enqueue. Processed 600 jobs across four worker processes at 31.7 jobs/sec with zero duplicates or lost jobs in a local benchmark.
- Designed a MongoDB compound claim index that reduced documents examined from 30,000 to one and reported execution time from 35 ms to below 1 ms on a synthetic dataset.
- Built a real-time React operations dashboard with SSE, job inspection, dead-letter replay and hourly throughput analytics.
