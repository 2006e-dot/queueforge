import { fork } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { enqueueSchema } from '@queueforge/shared';
import { connectDatabase, disconnectDatabase, JobModel, LogModel, QueueModel, Types } from '@queueforge/shared/db';
import { claimJob, enqueueJob, finishJob } from '@queueforge/shared/jobs';
import { temporaryMongo } from './mongo-fixture.mjs';

const workerFlag = '--worker';

async function runWorker() {
  const queueId = new Types.ObjectId(process.argv[3]);
  await connectDatabase(process.env.BENCHMARK_MONGO_URI);
  process.send('ready');
  await once(process, 'message');

  for (;;) {
    const job = await claimJob(queueId, 'bench-' + process.pid, 30_000);
    if (job) {
      await delay(4);
      if (!await finishJob(job, { result: { ok: true } })) throw new Error('Worker lost its lease');
      continue;
    }
    if (!await JobModel.exists({ queueId, status: { $in: ['queued', 'active'] } })) break;
    await delay(15);
  }
  await disconnectDatabase();
  process.disconnect();
}

async function benchmark() {
  const total = Number(process.argv[2] ?? 600);
  const workers = Number(process.argv[3] ?? 4);
  if (!Number.isInteger(total) || total < 1 || total > 50_000 || !Number.isInteger(workers) || workers < 1 || workers > 32) {
    throw new Error('Usage: npm run bench -- [jobs 1â€“50000] [workers 1â€“32]');
  }

  const mongo = await temporaryMongo();
  const children = [];
  try {
    const uri = mongo.getUri('queueforge_benchmark');
    await connectDatabase(uri);
    const queue = await QueueModel.create({ projectId: new Types.ObjectId(), name: 'benchmark', concurrency: workers });
    const payload = enqueueSchema.parse({ type: 'generate-report', maxAttempts: 1, payload: {} });
    for (let index = 0; index < total; index += 50) {
      await Promise.all(Array.from({ length: Math.min(50, total - index) }, () => enqueueJob(queue._id, payload)));
    }

    const sessions = Array.from({ length: workers }, () => {
      const child = fork(resolve('scripts/benchmark.mjs'), [workerFlag, String(queue._id)], {
        env: { ...process.env, BENCHMARK_MONGO_URI: uri }, execArgv: [],
      });
      children.push(child);
      const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
      const ready = Promise.race([
        once(child, 'message'),
        exited.then(({ code }) => { throw new Error('Benchmark worker exited before ready: ' + code); }),
      ]);
      return { child, ready, exited };
    });
    await Promise.all(sessions.map((worker) => worker.ready));
    const start = performance.now();
    for (const { child } of sessions) child.send('start');
    const exits = await Promise.all(sessions.map((worker) => worker.exited));
    const seconds = (performance.now() - start) / 1000;
    if (exits.some(({ code }) => code !== 0)) throw new Error('A benchmark worker exited unsuccessfully');

    const completed = await JobModel.countDocuments({ queueId: queue._id, status: 'completed' });
    const started = { message: 'Attempt started' };
    const [attempts, uniqueJobs] = await Promise.all([LogModel.countDocuments(started), LogModel.distinct('jobId', started)]);
    const duplicateAttempts = attempts - uniqueJobs.length;
    const lostJobs = total - completed;
    console.table([{ jobs: total, workers, completed, duplicateAttempts, lostJobs,
      seconds: Number(seconds.toFixed(2)), jobsPerSecond: Number((completed / seconds).toFixed(1)) }]);
    if (duplicateAttempts || lostJobs) process.exitCode = 1;
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    await disconnectDatabase();
    await mongo.stop();
  }
}

if (process.argv[2] === workerFlag) await runWorker();
else await benchmark();
