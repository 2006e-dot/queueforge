import { randomUUID } from 'node:crypto';
import { CronExpressionParser } from 'cron-parser';
import type { ClientSession } from 'mongoose';
import type { EnqueueInput, JobStatus } from './contracts.js';
import { JobModel, LogModel, QueueModel, ScheduleModel, transaction, Types, type JobRecord } from './db.js';

export const isDuplicate = (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === 11000;

export async function enqueueJob(queueId: Types.ObjectId, input: EnqueueInput, session?: ClientSession) {
  const now = new Date();
  const runAt = input.runAt ? new Date(input.runAt) : now;
  const data = {
    ...input,
    queueId,
    status: runAt > now ? 'scheduled' as const : 'queued' as const,
    runAt,
    attemptLimit: input.maxAttempts,
  };
  if (session || !input.idempotencyKey) {
    const [job] = await JobModel.create([data], { session });
    return { job, created: true };
  }

  const key = { queueId, idempotencyKey: input.idempotencyKey };
  try {
    const outcome = await JobModel.findOneAndUpdate(key, { $setOnInsert: data }, {
      upsert: true, new: true, includeResultMetadata: true,
    });
    return { job: outcome.value!, created: !outcome.lastErrorObject?.updatedExisting };
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    const existing = await JobModel.findOne(key);
    if (!existing) throw error;
    return { job: existing, created: false };
  }
}

export async function promoteReadyJobs() {
  await JobModel.updateMany(
    { status: { $in: ['scheduled', 'failed'] }, runAt: { $lte: new Date() } },
    { $set: { status: 'queued' } },
  );
}

export async function claimJob(queueId: Types.ObjectId, workerId: string, leaseMs: number) {
  return transaction(async (session) => {
    const now = new Date();
    const queue = await QueueModel.findOne({ _id: queueId, paused: false }).session(session).lean();
    if (!queue || queue.activeCount >= queue.concurrency) return null;

    const elapsedMs = Math.max(0, now.getTime() - queue.tokenUpdatedAt.getTime());
    const tokens = Math.min(queue.ratePerMin, queue.tokens + elapsedMs * queue.ratePerMin / 60_000);
    if (queue.ratePerMin > 0 && tokens < 1) return null;

    const job = await JobModel.findOneAndUpdate(
      { queueId, status: 'queued', runAt: { $lte: now } },
      {
        $set: {
          status: 'active',
          lockedBy: workerId,
          lockToken: randomUUID(),
          lockExpiresAt: new Date(now.getTime() + leaseMs),
        },
        $inc: { attempts: 1 },
      },
      { session, new: true, sort: { priority: -1, runAt: 1, _id: 1 } },
    ).lean();
    if (!job) return null;

    await QueueModel.updateOne({ _id: queueId }, {
      $inc: { activeCount: 1 },
      $set: { tokens: queue.ratePerMin > 0 ? tokens - 1 : 0, tokenUpdatedAt: now },
    }, { session });
    await writeLog(job, 'info', 'Attempt started', session);
    return job;
  });
}

export type ClaimedJob = NonNullable<Awaited<ReturnType<typeof claimJob>>>;

const liveLease = (job: ClaimedJob, now: Date) => ({
  _id: job._id,
  status: 'active',
  lockToken: job.lockToken,
  lockExpiresAt: { $gt: now },
});

export async function heartbeat(job: ClaimedJob, leaseMs: number) {
  const now = new Date();
  const update = await JobModel.updateOne(liveLease(job, now), {
    $set: { lockExpiresAt: new Date(now.getTime() + leaseMs) },
  });
  return update.matchedCount === 1;
}

export function backoffDelay(baseMs: number, attempt: number, random = Math.random) {
  const ceiling = Math.min(900_000, baseMs * 2 ** (attempt - 1));
  return Math.floor(ceiling * (0.5 + random() * 0.5));
}

const clearLease = { lockedBy: '', lockToken: '', lockExpiresAt: '' };
type JobOutcome = { result: unknown } | { error: { message: string; stack?: string } };

export async function finishJob(job: ClaimedJob, outcome: JobOutcome) {
  return transaction(async (session) => {
    const now = new Date();
    const succeeded = 'result' in outcome;
    const exhausted = job.attempts >= (job.attemptLimit ?? job.maxAttempts);
    let status: JobStatus = 'completed';
    if (!succeeded) status = exhausted ? 'dead' : 'failed';

    const set: Partial<JobRecord> = { status, finishedAt: status === 'failed' ? null : now };
    if (succeeded) {
      set.result = outcome.result;
      set.lastError = null;
    } else {
      set.lastError = outcome.error;
      if (status === 'failed') set.runAt = new Date(now.getTime() + backoffDelay(job.backoff, job.attempts));
    }

    const updated = await JobModel.updateOne(liveLease(job, now), { $set: set, $unset: clearLease }, { session });
    if (!updated.matchedCount) return false;

    await QueueModel.updateOne({ _id: job.queueId }, { $inc: { activeCount: -1 } }, { session });
    const message = succeeded ? 'Job completed' : outcome.error.message;
    await writeLog(job, succeeded ? 'info' : 'error', message, session);
    return true;
  });
}

export async function reapExpiredJobs(limit = 100) {
  const now = new Date();
  const jobs = await JobModel.find({ status: 'active', lockExpiresAt: { $lte: now } })
    .sort({ lockExpiresAt: 1 }).limit(limit).lean();
  let recovered = 0;
  for (const job of jobs) {
    const changed = await transaction(async (session) => {
      const exhausted = job.attempts >= (job.attemptLimit ?? job.maxAttempts);
      const message = 'Worker lease expired';
      const updated = await JobModel.updateOne(
        { _id: job._id, status: 'active', lockToken: job.lockToken, lockExpiresAt: { $lte: now } },
        {
          $set: { status: exhausted ? 'dead' : 'queued', runAt: now, finishedAt: exhausted ? now : null, lastError: { message } },
          $unset: clearLease,
        },
        { session },
      );
      if (!updated.matchedCount) return false;

      await QueueModel.updateOne({ _id: job.queueId }, { $inc: { activeCount: -1 } }, { session });
      await writeLog(job, 'warn', exhausted ? message + '. Attempt limit reached.' : message + '. Job requeued.', session);
      return true;
    });
    if (changed) recovered++;
  }
  return recovered;
}

export function nextCronRun(cron: string, from = new Date()) {
  return CronExpressionParser.parse(cron, { currentDate: from, tz: 'UTC' }).next().toDate();
}

export async function fireDueSchedules(limit = 50) {
  const now = new Date();
  const schedules = await ScheduleModel.find({ enabled: true, nextRunAt: { $lte: now } })
    .sort({ nextRunAt: 1 }).limit(limit).lean();
  let fired = 0;

  for (const schedule of schedules) {
    const changed = await transaction(async (session) => {
      const due = await ScheduleModel.findOneAndUpdate(
        { _id: schedule._id, enabled: true, nextRunAt: schedule.nextRunAt },
        { $set: { nextRunAt: nextCronRun(schedule.cron, now) } },
        { session },
      ).lean();
      if (!due) return false;

      await enqueueJob(due.queueId, {
        ...due.jobTemplate,
        idempotencyKey: 'schedule:' + due._id + ':' + due.nextRunAt.toISOString(),
      }, session);
      return true;
    });
    if (changed) fired++;
  }
  return fired;
}

function writeLog(
  job: { _id: Types.ObjectId; attempts: number },
  level: 'info' | 'warn' | 'error',
  message: string,
  session: ClientSession,
) {
  return LogModel.create([{ jobId: job._id, attempt: job.attempts, level, message }], { session });
}
