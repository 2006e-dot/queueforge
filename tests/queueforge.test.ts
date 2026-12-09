import { fork } from 'node:child_process';
import { once } from 'node:events';
import { temporaryMongo } from '../scripts/mongo-fixture.mjs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { enqueueSchema } from '@queueforge/shared';
import { connectDatabase, disconnectDatabase, JobModel, LogModel, ProjectModel, QueueModel, ScheduleModel, Types, UserModel } from '@queueforge/shared/db';
import { backoffDelay, claimJob, enqueueJob, finishJob, fireDueSchedules, heartbeat, promoteReadyJobs, reapExpiredJobs } from '@queueforge/shared/jobs';
import { AgentProcess } from '../apps/backend/src/agent-process';
import { createApp } from '../apps/backend/src/app';

const origin = 'http://localhost:5173';
let agent: AgentProcess;
let app: ReturnType<typeof createApp>;
function connectAgent(uri: string) {
  agent = new AgentProcess(uri);
  app = createApp({ agent, secret: 'test-secret-that-is-long-enough-for-this', webOrigin: origin, metricsToken: 'scrape-secret' });
}
const input = enqueueSchema.parse({ type: 'generate-report', payload: { report: 'test' }, backoff: 100 });
let replica: MongoMemoryReplSet;
let uri: string;

beforeAll(async () => {
  replica = await temporaryMongo();
  uri = replica.getUri('queueforge_tests');
  await connectDatabase(uri);
  connectAgent(uri);
});
afterAll(async () => {
  agent?.close();
  await disconnectDatabase();
  await replica?.stop();
});

const queue = async (settings: Partial<{ concurrency: number; paused: boolean; ratePerMin: number; tokens: number }> = {}) =>
  QueueModel.create({ projectId: new Types.ObjectId(), name: 'test-queue', ...settings });

test('concurrent enqueues deduplicate within a queue and retain original payload', async () => {
  const firstQueue = await queue();
  const secondQueue = await queue();
  const results = await Promise.all(Array.from({ length: 18 }, () =>
    enqueueJob(firstQueue._id, { ...input, idempotencyKey: 'daily-report' })));
  expect(new Set(results.map(({ job }) => String(job._id))).size).toBe(1);
  expect(results.filter((result) => result.created)).toHaveLength(1);
  const replay = await enqueueJob(firstQueue._id, { ...input, payload: {}, idempotencyKey: 'daily-report' });
  expect(replay.job.payload).toEqual(input.payload);
  expect((await enqueueJob(secondQueue._id, { ...input, idempotencyKey: 'daily-report' })).created).toBe(true);
});

test('competing workers claim unique jobs up to the shared concurrency limit', async () => {
  const shared = await queue({ concurrency: 4 });
  for (let index = 0; index < 20; index++) await enqueueJob(shared._id, { ...input, priority: index });
  const claims = (await Promise.all(Array.from({ length: 12 }, (_, index) =>
    claimJob(shared._id, 'worker-' + index, 10_000)))).filter((job) => job !== null);
  expect(claims).toHaveLength(4);
  expect(new Set(claims.map((job) => String(job._id))).size).toBe(4);
  expect(claims.map((job) => job.priority).sort((a, b) => b - a)).toEqual([19, 18, 17, 16]);
  await Promise.all(claims.map((job) => finishJob(job, { result: { ok: true } })));
  expect((await QueueModel.findById(shared._id))?.activeCount).toBe(0);
  expect(await JobModel.countDocuments({ queueId: shared._id, status: 'completed' })).toBe(4);
});

test('pause and token bucket are enforced across workers; a claim with no token stays queued', async () => {
  const shared = await queue({ concurrency: 8, paused: true, ratePerMin: 1, tokens: 1 });
  await enqueueJob(shared._id, input);
  await enqueueJob(shared._id, input);
  expect(await claimJob(shared._id, 'worker', 10_000)).toBeNull();
  await QueueModel.updateOne({ _id: shared._id }, { $set: { paused: false } });
  const claims = await Promise.all(['first', 'second', 'third'].map((id) => claimJob(shared._id, id, 10_000)));
  expect(claims.filter(Boolean)).toHaveLength(1);
  await finishJob(claims.find((job) => job !== null)!, { result: {} });
  expect(await claimJob(shared._id, 'another', 10_000)).toBeNull();
  await QueueModel.updateOne({ _id: shared._id }, { $set: { tokenUpdatedAt: new Date(Date.now() - 60_000) } });
  expect(await claimJob(shared._id, 'another', 10_000)).toBeTruthy();
});

test('delayed job promotion, jittered retry and dead-letter transition preserve the attempt history', async () => {
  const shared = await queue();
  const inserted = await enqueueJob(shared._id, { ...input, maxAttempts: 2, runAt: new Date(Date.now() + 60_000).toISOString() });
  expect(inserted.job.status).toBe('scheduled');
  expect(await claimJob(shared._id, 'worker', 10_000)).toBeNull();
  await JobModel.updateOne({ _id: inserted.job._id }, { $set: { runAt: new Date(0) } });
  await promoteReadyJobs();
  const first = (await claimJob(shared._id, 'worker', 10_000))!;
  await finishJob(first, { error: { message: 'temporary error' } });
  const waiting = (await JobModel.findById(first._id))!;
  expect(waiting.status).toBe('failed');
  expect(waiting.runAt.getTime()).toBeGreaterThan(first.runAt.getTime());
  expect(await claimJob(shared._id, 'worker', 10_000)).toBeNull();
  await JobModel.updateOne({ _id: first._id }, { $set: { runAt: new Date(0) } });
  await promoteReadyJobs();
  const next = (await claimJob(shared._id, 'worker', 10_000))!;
  expect(next.attempts).toBe(2);
  expect(backoffDelay(100, 2, () => 0)).toBe(100);
  expect(backoffDelay(100, 2, () => 0.5)).toBe(150);
  await finishJob(next, { error: { message: 'permanent error' } });
  const dead = (await JobModel.findById(first._id))!;
  expect(dead.status).toBe('dead');
  expect(dead.lastError?.message).toBe('permanent error');
  expect(await LogModel.countDocuments({ jobId: first._id })).toBe(4);
});

test('heartbeat extends a lease and a stale worker cannot overwrite a recovered attempt', async () => {
  const shared = await queue({ concurrency: 1 });
  await enqueueJob(shared._id, input);
  const first = (await claimJob(shared._id, 'same-worker-id', 10_000))!;
  expect(await heartbeat(first, 20_000)).toBe(true);
  expect((await JobModel.findById(first._id))!.lockExpiresAt!.getTime()).toBeGreaterThan(first.lockExpiresAt!.getTime());
  await JobModel.updateOne({ _id: first._id }, { $set: { lockExpiresAt: new Date(0) } });
  await Promise.all([reapExpiredJobs(), reapExpiredJobs()]);
  const second = (await claimJob(shared._id, 'same-worker-id', 10_000))!;
  expect(String(second._id)).toBe(String(first._id));
  expect(second.lockToken).not.toBe(first.lockToken);
  expect(await finishJob(first, { result: { stale: true } })).toBe(false);
  expect(await heartbeat(first, 20_000)).toBe(false);
  expect(await finishJob(second, { result: { recovered: true } })).toBe(true);
  expect((await QueueModel.findById(shared._id))?.activeCount).toBe(0);
});

test('a killed worker leaves a lease that the reaper recovers for a replacement worker', async () => {
  const shared = await queue({ concurrency: 1 });
  const { job } = await enqueueJob(shared._id, input);
  const child = fork(resolve('tests/claim-fixture.mjs'), [String(shared._id)], {
    env: { ...process.env, MONGODB_URI: uri }, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  try {
    const claimed = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(([code]) => { throw new Error('Claim fixture exited with ' + code); }),
    ]);
    expect(claimed[0]).toEqual({ id: String(job._id) });
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    expect((await JobModel.findById(job._id))?.status).toBe('active');
    await delay(1400);
    await reapExpiredJobs();
    const recovered = (await claimJob(shared._id, 'replacement', 10_000))!;
    expect(recovered.attempts).toBe(2);
    expect(await finishJob(recovered, { result: {} })).toBe(true);
    expect(await LogModel.exists({ jobId: job._id, level: 'warn' })).toBeTruthy();
  } finally {
    if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill('SIGKILL');
  }
});

test('concurrent scheduler instances create one job and advance the cursor together', async () => {
  const shared = await queue();
  const schedule = await ScheduleModel.create({
    queueId: shared._id, name: 'Minute report', cron: '* * * * *', jobTemplate: input,
    nextRunAt: new Date(Date.now() - 1000), enabled: true,
  });
  const results = await Promise.all(Array.from({ length: 8 }, () => fireDueSchedules()));
  expect(results.reduce((sum, count) => sum + count, 0)).toBe(1);
  expect(await JobModel.countDocuments({ queueId: shared._id })).toBe(1);
  expect((await ScheduleModel.findById(schedule._id))!.nextRunAt.getTime()).toBeGreaterThan(Date.now());
});

test('auth, project isolation, public enqueue, cursor pagination and operator actions work over HTTP', async () => {
  const client = request.agent(app);
  const signup = await client.post('/api/auth/signup').set('Origin', origin)
    .send({ email: 'owner@example.com', password: 'test-password!' }).expect(201);
  expect(signup.headers['set-cookie'][0]).toContain('HttpOnly');
  const renewed = await client.post('/api/auth/refresh').set('Origin', origin).expect(200);
  const auth = 'Bearer ' + renewed.body.accessToken;
  await client.post('/api/auth/refresh').set('Origin', 'https://unrelated.example').expect(403);

  const created = await client.post('/api/projects').set('Authorization', auth).send({ name: 'Operations' }).expect(201);
  const path = '/api/projects/' + created.body.project._id;
  const queueResponse = await client.post(path + '/queues').set('Authorization', auth).send({ name: 'reports' }).expect(201);
  expect((await ProjectModel.findById(created.body.project._id))?.apiKeyHash).not.toBe(created.body.apiKey);
  const endpoint = '/api/v1/queues/reports/jobs';
  await client.post(endpoint).send(input).expect(401);
  const publicJob = await client.post(endpoint).set('X-API-Key', created.body.apiKey)
    .send({ ...input, idempotencyKey: 'request-1' }).expect(201);
  const replay = await client.post(endpoint).set('X-API-Key', created.body.apiKey)
    .send({ ...input, idempotencyKey: 'request-1' }).expect(200);
  expect(replay.body.id).toBe(publicJob.body.id);
  await client.post(endpoint).set('X-API-Key', created.body.apiKey).send(input).expect(201);
  const page = await client.get(path + '/jobs?limit=1').set('Authorization', auth).expect(200);
  const next = await client.get(path + '/jobs').query({ cursor: page.body.nextCursor, limit: 1 }).set('Authorization', auth).expect(200);
  expect(next.body.jobs[0]._id).not.toBe(page.body.jobs[0]._id);
  const jobPath = path + '/jobs/' + publicJob.body.id;
  await client.post(jobPath + '/cancel').set('Authorization', auth).expect(204);
  expect((await client.get(jobPath).set('Authorization', auth).expect(200)).body.job.status).toBe('cancelled');
  await client.post(jobPath + '/retry').set('Authorization', auth).expect(204);
  const overview = await client.get(path + '/overview').set('Authorization', auth).expect(200);
  expect(overview.body.counts.queued).toBe(2);
  expect(overview.body.activity).toHaveLength(24);

  const outsider = await request(app).post('/api/auth/signup').send({ email: 'outsider@example.com', password: 'test-password!' }).expect(201);
  await request(app).get(jobPath).set('Authorization', 'Bearer ' + outsider.body.accessToken).expect(404);
  await client.patch(path + '/queues/' + queueResponse.body._id).set('Authorization', auth).send({ paused: true }).expect(200);
  await client.delete(jobPath).set('Authorization', auth).expect(204);
  await client.get(jobPath).set('Authorization', auth).expect(404);
  await client.get('/metrics').expect(401);
  await client.get('/metrics').set('Authorization', 'Bearer scrape-secret').expect(200).expect(/queueforge_jobs/);
  await client.get('/api/openapi.json').expect(200).expect(/Enqueue a job/);
  await client.post('/api/auth/logout').set('Origin', origin).expect(204);
  await client.post('/api/auth/refresh').set('Origin', origin).expect(401);
  const { secretKey } = signup.body;
  expect(secretKey).toMatch(/^qfsk_/);
  expect((await UserModel.findOne({ email: 'owner@example.com' }).lean())?.secretKeyHash).not.toBe(secretKey);
  const login = (body: object) => client.post('/api/auth/login').set('Origin', origin).send({ email: 'OWNER@example.com', ...body });
  await login({ password: 'invalid-password', secretKey }).expect(401);
  await login({ password: 'test-password!' }).expect(401);
  await login({ password: 'test-password!', secretKey: 'qfsk_wrong' }).expect(401);
  const signedIn = await login({ password: 'test-password!', secretKey }).expect(200);
  expect(signedIn.body.secretKey).toBeUndefined();

  const reset = (body: object) => request(app).post('/api/auth/reset-password').set('Origin', origin)
    .send({ email: 'owner@example.com', password: 'new-password-2026', ...body });
  await reset({ secretKey: 'qfsk_wrong' }).expect(401);
  await reset({ secretKey }).expect(200);
  await client.post('/api/auth/refresh').set('Origin', origin).expect(401);
  await login({ password: 'test-password!', secretKey }).expect(401);
  await login({ password: 'new-password-2026', secretKey }).expect(200);

  const legacy = await UserModel.create({ email: 'legacy@example.com', passwordHash: await bcrypt.hash('legacy-password', 4) });
  const upgraded = await request(app).post('/api/auth/login').send({ email: 'legacy@example.com', password: 'legacy-password' }).expect(200);
  expect(upgraded.body.secretKey).toMatch(/^qfsk_/);
  expect((await UserModel.findById(legacy._id).lean())?.secretKeyHash).toBeTruthy();
  await request(app).post('/api/auth/login').send({ email: 'legacy@example.com', password: 'legacy-password' }).expect(401);
});

test('LangGraph persists evidence and allows exactly one project-scoped, approved replay attempt', async () => {
  const owner = await request(app).post('/api/auth/signup')
    .send({ email: 'agent-owner@example.com', password: 'test-password!' }).expect(201);
  const auth = 'Bearer ' + owner.body.accessToken;
  const createProject = (name: string) => request(app).post('/api/projects').set('Authorization', auth).send({ name });
  const [project, other] = await Promise.all([createProject('Agent project'), createProject('Other project')]);
  const projectId = new Types.ObjectId(project.body.project._id);
  const queue = await QueueModel.create({ projectId, name: 'webhooks' });
  const job = await JobModel.create({
    ...input, queueId: queue._id, status: 'dead', attempts: 3, attemptLimit: 3,
    runAt: new Date(), finishedAt: new Date(), lastError: { message: 'Webhook returned HTTP 503' },
  });
  const log = await LogModel.create({ jobId: job._id, attempt: 3, level: 'error', message: 'Webhook returned HTTP 503' });
  const path = '/api/projects/' + projectId + '/investigations';
  const create = () => request(app).post(path).set('Authorization', auth)
    .send({ jobId: String(job._id), question: 'Why did this job fail?' });
  const started = await create().expect(201);
  const id = started.body.id;
  agent.close();
  connectAgent(uri);
  expect(started.body.summary.diagnosis).toContain('HTTP 503');
  expect(started.body.evidence.slice(0, 2).map((item: { tool: string }) => item.tool)).toEqual(['queue', 'attempts']);
  expect(started.body.evidence[1].refs).toContainEqual({ jobId: String(job._id), logId: String(log._id), attempt: 3 });
  await request(app).get(path + '/' + id).set('Authorization', auth).expect(200);
  await request(app).get('/api/projects/' + other.body.project._id + '/investigations/' + id)
    .set('Authorization', auth).expect(404);
  expect(await claimJob(queue._id, 'agent-test-worker', 10_000)).toBeNull();

  const decision = (investigationId: string, approved: boolean) => request(app)
    .post(path + '/' + investigationId + '/decision').set('Authorization', auth).send({ approved });
  const decline = await create().expect(201);
  expect((await decision(decline.body.id, false).expect(200)).body.outcome).toBe('declined');
  expect((await decision(decline.body.id, true).expect(200)).body.outcome).toBe('declined');

  const replayed = await decision(id, true).expect(200);
  expect(replayed.body.outcome).toBe('replayed');
  await decision(id, true).expect(200);
  const attempt = await claimJob(queue._id, 'agent-test-worker', 10_000);
  expect(attempt?.attempts).toBe(4);
  expect(attempt?.attemptLimit).toBe(4);
  await finishJob(attempt!, { error: { message: 'Webhook returned HTTP 503' } });
  const status = await request(app).get(path + '/' + id).set('Authorization', auth).expect(200);
  expect(status.body.replayStatus).toBe('dead');
  expect((await decision(id, true).expect(200)).body.replayStatus).toBe('dead');
  expect(await LogModel.countDocuments({ jobId: job._id, message: 'Single replay approved by operator' })).toBe(1);

  await QueueModel.updateOne({ _id: queue._id }, { paused: true });
  const paused = await create().expect(201);
  expect((await decision(paused.body.id, true).expect(200)).body.outcome).toBe('blocked');
  expect((await JobModel.findById(job._id))?.attempts).toBe(4);

});
