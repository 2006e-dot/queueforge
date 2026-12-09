import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { connectDatabase, disconnectDatabase, QueueModel } from '@queueforge/shared/db';
import { claimJob, finishJob, fireDueSchedules, heartbeat, promoteReadyJobs, reapExpiredJobs, type ClaimedJob } from '@queueforge/shared/jobs';
import { runHandler } from './handlers.js';

const workerId = hostname() + ':' + process.pid + ':' + randomUUID().slice(0, 8);
const leaseMs = 30_000;
const parallelism = Number(process.env.WORKER_PARALLELISM ?? 4);
if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 100) {
  throw new Error('WORKER_PARALLELISM must be an integer from 1 to 100');
}
const allowedHosts = new Set((process.env.WEBHOOK_ALLOWED_HOSTS ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean));
const running = new Set<Promise<void>>();
const stop = new AbortController();
let queueOffset = 0;

async function attempt(job: ClaimedJob) {
  const abort = new AbortController();
  let inFlight: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (inFlight) return;
    inFlight = (async () => {
      try {
        if (!await heartbeat(job, leaseMs)) abort.abort();
      } catch (error) {
        console.error('Heartbeat failed for job %s', job._id, error);
        abort.abort();
      } finally {
        inFlight = undefined;
      }
    })();
  }, leaseMs / 3);

  try {
    let outcome: Parameters<typeof finishJob>[1];
    try {
      outcome = { result: await runHandler(job, allowedHosts, abort.signal) };
    } catch (error) {
      outcome = { error: error instanceof Error
        ? { message: error.message.slice(0, 1000), stack: error.stack?.slice(0, 8000) }
        : { message: String(error).slice(0, 1000) } };
    }
    clearInterval(timer);
    await inFlight;
    if (!abort.signal.aborted) await finishJob(job, outcome);
  } finally {
    clearInterval(timer);
  }
}

async function dispatch() {
  const queues = await QueueModel.find({ paused: false }).sort({ _id: 1 }).select('_id').lean();
  if (!queues.length) return;
  let misses = 0;
  while (!stop.signal.aborted && running.size < parallelism && misses < queues.length) {
    const queue = queues[queueOffset++ % queues.length];
    const job = await claimJob(queue._id, workerId, leaseMs);
    if (!job) {
      misses++;
      continue;
    }
    misses = 0;
    const task = attempt(job)
      .catch((error) => console.error('Job completion failed for %s', job._id, error))
      .finally(() => running.delete(task));
    running.add(task);
  }
}

async function loop(operation: () => Promise<unknown>, interval: number, label: string) {
  while (!stop.signal.aborted) {
    try {
      await operation();
      await delay(interval, undefined, { signal: stop.signal });
    } catch (error) {
      if (stop.signal.aborted) break;
      console.error('%s failed', label, error);
      await delay(1000, undefined, { signal: stop.signal }).catch(() => undefined);
    }
  }
}

await connectDatabase(process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/queueforge?replicaSet=rs0&directConnection=true');
process.once('SIGTERM', () => stop.abort());
process.once('SIGINT', () => stop.abort());
console.info('QueueForge worker %s ready with %s slots', workerId, parallelism);
await Promise.all([
  loop(dispatch, 250, 'Dispatch'),
  loop(promoteReadyJobs, 500, 'Ready jobs'),
  loop(reapExpiredJobs, 2000, 'Lease recovery'),
  loop(fireDueSchedules, 1000, 'Scheduler'),
]);
await Promise.allSettled(running);
await disconnectDatabase();
