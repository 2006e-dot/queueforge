import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { enqueueSchema, queueSchema, queueSettingsSchema, scheduleSchema, statusSchema, type JobStatus } from '@queueforge/shared';
import { JobModel, LogModel, QueueModel, ScheduleModel, transaction, type Types } from '@queueforge/shared/db';
import { enqueueJob, isDuplicate, nextCronRun } from '@queueforge/shared/jobs';
import { escapeSearch, HttpError, objectId, project } from './http.js';
import { getOverview } from './overview.js';

const jobQuery = z.object({
  queueId: z.string().optional(),
  status: statusSchema.optional(),
  search: z.string().trim().max(100).optional(),
  cursor: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

async function ownedQueue(response: Response, value: unknown) {
  const queue = await QueueModel.findOne({ _id: objectId(value), projectId: project(response)._id }).lean();
  if (!queue) throw new HttpError(404, 'Queue not found');
  return queue;
}

async function ownedJob(response: Response, value: unknown) {
  const job = await JobModel.findById(objectId(value)).select('-lockToken').lean();
  if (!job) throw new HttpError(404, 'Job not found');
  const queue = await QueueModel.findOne({ _id: job.queueId, projectId: project(response)._id }).lean();
  if (!queue) throw new HttpError(404, 'Job not found');
  return { ...job, queueName: queue.name };
}

async function listJobs(request: Request, response: Response) {
  const query = jobQuery.parse(request.query);
  const queues = await QueueModel.find({ projectId: project(response)._id }).select('name').lean();
  const queueNames = new Map(queues.map((queue) => [String(queue._id), queue.name]));
  const queueIds = query.queueId ? [await ownedQueue(response, query.queueId)].map((queue) => queue._id) : queues.map((queue) => queue._id);
  const clauses: Record<string, unknown>[] = [{ queueId: { $in: queueIds } }];
  if (query.status) clauses.push({ status: query.status });
  if (query.search) {
    const search = new RegExp(escapeSearch(query.search), 'i');
    const choices: Record<string, unknown>[] = [
      { type: search },
      { idempotencyKey: search },
      { queueId: { $in: queues.filter((queue) => search.test(queue.name)).map((queue) => queue._id) } },
    ];
    if (/^[a-f\d]{24}$/i.test(query.search)) choices.push({ _id: objectId(query.search) });
    clauses.push({ $or: choices });
  }
  if (query.cursor) {
    const [time, id, extra] = Buffer.from(query.cursor, 'base64url').toString('utf8').split('|');
    const createdAt = new Date(time);
    if (extra !== undefined || !Number.isFinite(createdAt.getTime())) throw new HttpError(400, 'Invalid cursor');
    clauses.push({ $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: objectId(id) } }] });
  }

  const results = await JobModel.find({ $and: clauses }).sort({ createdAt: -1, _id: -1 }).limit(query.limit + 1)
    .select('-payload -result -lastError -lockToken').lean();
  const jobs = results.slice(0, query.limit);
  const last = jobs.at(-1);
  const nextCursor = results.length > query.limit && last
    ? Buffer.from(last.createdAt.toISOString() + '|' + last._id).toString('base64url')
    : null;
  response.json({ jobs: jobs.map((job) => ({ ...job, queueName: queueNames.get(String(job.queueId)) })), nextCursor });
}

const actionSchema = z.enum(['retry', 'cancel', 'requeue']);
const allowedActions: Record<z.infer<typeof actionSchema>, JobStatus[]> = {
  cancel: ['scheduled', 'queued', 'failed'],
  retry: ['failed', 'cancelled'],
  requeue: ['dead'],
};

function safeNextRun(cron: string) {
  try {
    return nextCronRun(cron);
  } catch {
    throw new HttpError(400, 'Invalid UTC cron expression');
  }
}

function openEvents(request: Request, response: Response, id: Types.ObjectId) {
  response.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();
  response.write(': connected\n\n');

  let closed = false;
  let timer: NodeJS.Timeout;
  let previous = '';
  const emit = async () => {
    try {
      const data = JSON.stringify(await getOverview(id));
      if (closed) return;
      if (data !== previous) {
        response.write('event: overview\ndata: ' + data + '\n\n');
        previous = data;
      } else {
        response.write(': heartbeat\n\n');
      }
    } catch (error) {
      console.error('Event stream query failed', error);
      response.end();
      return;
    }
    timer = setTimeout(() => { void emit(); }, 2500);
  };

  const expire = setTimeout(() => response.end(), 5 * 60_000);
  response.on('close', () => {
    closed = true;
    clearTimeout(timer);
    clearTimeout(expire);
  });
  request.socket.setNoDelay(true);
  void emit();
}

export const dashboard = Router();
dashboard.get('/overview', async (_request, response) => response.json(await getOverview(project(response)._id)));
dashboard.get('/events', (request, response) => openEvents(request, response, project(response)._id));
dashboard.get('/queues', async (_request, response) => response.json((await getOverview(project(response)._id)).queues));

dashboard.post('/queues', async (request, response) => {
  const input = queueSchema.parse(request.body);
  try {
    const queue = await QueueModel.create({ ...input, projectId: project(response)._id, tokens: input.ratePerMin ?? 0 });
    response.status(201).json(queue);
  } catch (error) {
    if (isDuplicate(error)) throw new HttpError(409, 'A queue with that name already exists');
    throw error;
  }
});

dashboard.patch('/queues/:queueId', async (request, response) => {
  const queue = await ownedQueue(response, request.params.queueId);
  const input = queueSettingsSchema.partial().parse(request.body);
  const updated = await transaction(async (session) => {
    const current = await QueueModel.findById(queue._id).session(session).lean();
    if (!current) throw new HttpError(404, 'Queue not found');

    const tokens = input.ratePerMin !== undefined && input.ratePerMin !== current.ratePerMin
      ? { tokens: input.ratePerMin, tokenUpdatedAt: new Date() } : {};
    return QueueModel.findByIdAndUpdate(queue._id, { $set: { ...input, ...tokens } }, { new: true, session });
  });
  response.json(updated);
});

dashboard.post('/queues/:queueId/jobs', async (request, response) => {
  const queue = await ownedQueue(response, request.params.queueId);
  const { job, created } = await enqueueJob(queue._id, enqueueSchema.parse(request.body));
  const output = job.toObject();
  delete output.lockToken;
  response.status(created ? 201 : 200).json(output);
});

dashboard.get('/jobs', listJobs);
dashboard.get('/jobs/:jobId', async (request, response) => {
  const job = await ownedJob(response, request.params.jobId);
  const logs = await LogModel.find({ jobId: job._id }).sort({ ts: 1, _id: 1 }).lean();
  response.json({ job, logs });
});

dashboard.post('/jobs/:jobId/:action', async (request, response) => {
  const action = actionSchema.parse(request.params.action);
  const job = await ownedJob(response, request.params.jobId);
  await transaction(async (session) => {
    const current = await JobModel.findOne({ _id: job._id, status: { $in: allowedActions[action] } }).session(session).lean();
    if (!current) throw new HttpError(409, 'This action is unavailable for the current job status');

    const now = new Date();
    const update = action === 'cancel'
      ? { status: 'cancelled', finishedAt: now }
      : {
          status: 'queued', runAt: now, finishedAt: null, lastError: null,
          attemptLimit: current.attempts + current.maxAttempts,
        };
    await JobModel.updateOne({ _id: current._id }, { $set: update }, { session });
    await LogModel.create([{
      jobId: current._id, attempt: current.attempts, level: 'info',
      message: action === 'cancel' ? 'Job cancelled by operator' : 'Job queued by operator',
    }], { session });
  });
  response.sendStatus(204);
});

dashboard.delete('/jobs/:jobId', async (request, response) => {
  const job = await ownedJob(response, request.params.jobId);
  await transaction(async (session) => {
    const deleted = await JobModel.deleteOne({ _id: job._id, status: { $ne: 'active' } }, { session });
    if (!deleted.deletedCount) throw new HttpError(409, 'Active jobs cannot be deleted');
    await LogModel.deleteMany({ jobId: job._id }, { session });
  });
  response.sendStatus(204);
});

dashboard.get('/schedules', async (_request, response) => {
  const queues = await QueueModel.find({ projectId: project(response)._id }).distinct('_id');
  response.json(await ScheduleModel.find({ queueId: { $in: queues } }).sort({ createdAt: -1 }).lean());
});

dashboard.post('/schedules', async (request, response) => {
  const input = scheduleSchema.parse(request.body);
  const queue = await ownedQueue(response, input.queueId);
  response.status(201).json(await ScheduleModel.create({
    ...input, queueId: queue._id, nextRunAt: safeNextRun(input.cron),
  }));
});

dashboard.patch('/schedules/:scheduleId', async (request, response) => {
  const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
  const schedule = await ScheduleModel.findById(objectId(request.params.scheduleId)).lean();
  if (!schedule) throw new HttpError(404, 'Schedule not found');
  await ownedQueue(response, String(schedule.queueId));
  const updates = enabled ? { enabled, nextRunAt: safeNextRun(schedule.cron) } : { enabled };
  await ScheduleModel.updateOne({ _id: schedule._id, enabled: !enabled }, { $set: updates });
  response.sendStatus(204);
});
