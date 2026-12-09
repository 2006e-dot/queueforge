import { emptyCounts, type ActivityPoint, type JobStatus } from '@queueforge/shared';
import { JobModel, QueueModel, type Types } from '@queueforge/shared/db';

const hourMs = 60 * 60 * 1000;

export async function getOverview(projectId: Types.ObjectId) {
  const queues = await QueueModel.find({ projectId }).select('name concurrency ratePerMin paused').sort({ name: 1 }).lean();
  const queueIds = queues.map((queue) => queue._id);
  const queueNames = new Map(queues.map((queue) => [String(queue._id), queue.name]));
  const lastHour = Math.floor(Date.now() / hourMs) * hourMs;
  const since = new Date(lastHour - 23 * hourMs);

  const [totals, hours, jobs] = await Promise.all([
    JobModel.aggregate<{ _id: { queueId: Types.ObjectId; status: JobStatus }; count: number }>([
      { $match: { queueId: { $in: queueIds } } },
      { $group: { _id: { queueId: '$queueId', status: '$status' }, count: { $sum: 1 } } },
    ]),
    JobModel.aggregate<{ _id: { time: Date; status: 'completed' | 'dead' }; count: number }>([
      { $match: { queueId: { $in: queueIds }, finishedAt: { $gte: since }, status: { $in: ['completed', 'dead'] } } },
      { $group: { _id: { time: { $dateTrunc: { date: '$finishedAt', unit: 'hour' } }, status: '$status' }, count: { $sum: 1 } } },
    ]),
    JobModel.find({ queueId: { $in: queueIds } }).sort({ createdAt: -1, _id: -1 }).limit(6)
      .select('-payload -result -lastError -lockToken').lean(),
  ]);

  const counts = emptyCounts();
  const perQueue = new Map(queues.map((queue) => [String(queue._id), emptyCounts()]));
  for (const { _id, count } of totals) {
    counts[_id.status] += count;
    perQueue.get(String(_id.queueId))![_id.status] = count;
  }

  const activity: ActivityPoint[] = Array.from({ length: 24 }, (_, index) => ({
    time: new Date(since.getTime() + index * hourMs).toISOString(), completed: 0, dead: 0,
  }));
  for (const { _id, count } of hours) {
    const index = (_id.time.getTime() - since.getTime()) / hourMs;
    if (activity[index]) activity[index][_id.status] = count;
  }

  return {
    counts,
    activity,
    queues: queues.map((queue) => ({ ...queue, counts: perQueue.get(String(queue._id))! })),
    recentJobs: jobs.map((job) => ({ ...job, queueName: queueNames.get(String(job.queueId)) })),
  };
}
