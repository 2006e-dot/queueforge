import { emptyCounts, type Job, type JobLog, type Overview, type Queue, type Schedule } from '@queueforge/shared';

const now = new Date();
const earlier = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const hourStart = Math.floor(now.getTime() / 3_600_000) * 3_600_000;

const queues: Queue[] = [
  { _id: 'email', name: 'email-notifications', concurrency: 8, ratePerMin: 120, paused: false,
    counts: { ...emptyCounts(), active: 8, queued: 14, completed: 1842, failed: 2, dead: 1 } },
  { _id: 'reports', name: 'report-generation', concurrency: 4, ratePerMin: 0, paused: false,
    counts: { ...emptyCounts(), active: 3, queued: 7, completed: 966, scheduled: 3 } },
  { _id: 'webhooks', name: 'webhook-delivery', concurrency: 6, ratePerMin: 60, paused: false,
    counts: { ...emptyCounts(), active: 5, queued: 11, completed: 701, failed: 3, dead: 4 } },
  { _id: 'images', name: 'image-processing', concurrency: 3, ratePerMin: 0, paused: true,
    counts: { ...emptyCounts(), queued: 4, completed: 267, dead: 1 } },
];

type DemoJob = [string, number, Job['type'], Job['status'], number, Record<string, unknown>];
const samples: DemoJob[] = [
  ['9a71f430', 0, 'send-email', 'completed', 0.3, { to: 'avery@example.com', subject: 'Your weekly digest' }],
  ['db2276ca', 2, 'webhook', 'active', 1, { url: 'https://example.com/events', body: { event: 'invoice.paid' } }],
  ['7e12c075', 1, 'generate-report', 'completed', 3, { report: 'weekly-summary', rows: [24, 18, 35] }],
  ['81f62b1a', 0, 'send-email', 'queued', 5, { to: 'riley@example.com', subject: 'Verify your account' }],
  ['c140ab8e', 2, 'custom-webhook', 'failed', 8, { url: 'https://example.com/events', body: { event: 'sync.completed' } }],
  ['eac792f1', 3, 'resize-image', 'dead', 12, { source: '/uploads/profile.png', width: 640 }],
  ['3fd9b180', 1, 'generate-report', 'scheduled', 21, { report: 'daily-activity' }],
  ['f9c1a3de', 0, 'send-email', 'cancelled', 34, { to: 'sam@example.com' }],
  ['22301eb1', 2, 'webhook', 'completed', 52, { url: 'https://example.com/events' }],
];

const demoErrors: Partial<Record<Job['status'], { message: string; stack: string }>> = {
  failed: { message: 'Webhook returned HTTP 503', stack: 'Error: Webhook returned HTTP 503\n    at webhook (handlers.ts:39:19)' },
  dead: { message: 'Source image is unavailable', stack: 'Error: Source image is unavailable\n    at resizeImage (handlers.ts:58:13)' },
};

export const demoJobs: Job[] = samples.map(([id, queue, type, status, age, payload]) => ({
  _id: '66b98fad0cd2b8ab' + id,
  queueId: queues[queue]._id,
  queueName: queues[queue].name,
  type, status, payload,
  priority: queue === 2 ? 5 : 0,
  attempts: status === 'dead' ? 3 : status === 'failed' ? 2 : ['completed', 'active'].includes(status) ? 1 : 0,
  maxAttempts: 3,
  backoff: 1000,
  runAt: status === 'scheduled' ? earlier(-30) : earlier(age),
  createdAt: earlier(age),
  finishedAt: ['completed', 'dead', 'cancelled'].includes(status) ? earlier(age - 0.2) : null,
  result: status === 'completed' ? { processed: true } : undefined,
  lastError: demoErrors[status],
}));

export function demoJobDetail(id: string) {
  const job = demoJobs.find((item) => item._id === id);
  if (!job) throw new Error('Job not found');
  const logs: JobLog[] = [];
  for (let attempt = 1; attempt <= job.attempts; attempt++) {
    logs.push({ _id: id + '-' + attempt, attempt, level: 'info', message: 'Attempt started', ts: job.createdAt });
    if (job.lastError || job.status === 'completed') {
      logs.push({
        _id: id + '-end-' + attempt, attempt, level: job.lastError ? 'error' : 'info',
        message: job.lastError?.message ?? 'Job completed', ts: job.finishedAt ?? job.createdAt,
      });
    }
  }
  return { job, logs };
}

export const demoSchedules: Schedule[] = [
  {
    _id: 'daily', name: 'Daily activity report', queueId: 'reports', cron: '0 6 * * *',
    nextRunAt: earlier(-90), enabled: true, jobTemplate: { type: 'generate-report', priority: 0, maxAttempts: 3, backoff: 1000, payload: { report: 'daily-activity' } },
  },
  {
    _id: 'weekly', name: 'Weekly digest', queueId: 'email', cron: '0 9 * * 1',
    nextRunAt: earlier(-2500), enabled: false, jobTemplate: { type: 'send-email', priority: 2, maxAttempts: 3, backoff: 1000, payload: { to: 'team@example.com' } },
  },
];

export const demoOverview: Overview = {
  queues,
  counts: { scheduled: 3, queued: 36, active: 16, completed: 3776, failed: 5, dead: 6, cancelled: 0 },
  recentJobs: demoJobs.slice(0, 6),
  activity: [22, 31, 25, 39, 38, 56, 48, 63, 53, 83, 75, 102, 127, 106, 136, 117, 162, 150, 132, 176, 201, 166, 196, 219].map((completed, index) => ({
    time: new Date(hourStart - (23 - index) * 3_600_000).toISOString(),
    completed,
    dead: [2, 6, 9, 13, 16, 21].includes(index) ? 1 : 0,
  })),
};
