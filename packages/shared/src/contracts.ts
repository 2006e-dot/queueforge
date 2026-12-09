import { z } from 'zod';

export const jobStatuses = ['scheduled', 'queued', 'active', 'completed', 'failed', 'dead', 'cancelled'] as const;
export const jobTypes = ['send-email', 'webhook', 'generate-report', 'resize-image', 'custom-webhook'] as const;
export const statusSchema = z.enum(jobStatuses);
export const typeSchema = z.enum(jobTypes);
export type JobStatus = z.infer<typeof statusSchema>;
export type JobType = z.infer<typeof typeSchema>;

export const credentialsSchema = z.object({
  email: z.email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(8).refine((value) => new TextEncoder().encode(value).length <= 72, 'Password must be at most 72 bytes'),
});
const secretKey = z.string().trim().min(1, 'Enter your secret key').max(120);
export const loginSchema = credentialsSchema.extend({ secretKey: secretKey.optional() });
export const resetPasswordSchema = credentialsSchema.extend({ secretKey });
export const projectSchema =z.object({ name: z.string().trim().min(2).max(60) });
export const queueNameSchema = z.string().min(2).max(50).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single hyphens');
export const queueSettingsSchema = z.object({
  concurrency: z.number().int().min(1).max(100),
  ratePerMin: z.number().int().min(0).max(60_000),
  paused: z.boolean(),
});
export const queueSchema = queueSettingsSchema.partial().extend({ name: queueNameSchema });

const jobTemplate = z.object({
  type: typeSchema,
  payload: z.record(z.string(), z.unknown()).default({}),
  priority: z.number().int().min(0).max(100).default(0),
  maxAttempts: z.number().int().min(1).max(10).default(3),
  backoff: z.number().int().min(100).max(300_000).default(1000),
});
export const enqueueSchema = jobTemplate.extend({
  runAt: z.iso.datetime({ offset: true }).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});
export const scheduleSchema = z.object({
  name: z.string().trim().min(2).max(60),
  queueId: z.string().regex(/^[0-9a-f]{24}$/i),
  cron: z.string().trim().max(120).refine((value) => value.split(/\s+/).length === 5, 'Use a five-field UTC cron expression'),
  enabled: z.boolean().default(true),
  jobTemplate,
});
export type EnqueueInput = z.output<typeof enqueueSchema>;

export type StatusCounts = Record<JobStatus, number>;
export const emptyCounts = (): StatusCounts => ({
  scheduled: 0, queued: 0, active: 0, completed: 0, failed: 0, dead: 0, cancelled: 0,
});

export interface Project {
  _id: string;
  name: string;
  apiKeyPrefix: string;
}

export interface Queue {
  _id: string;
  name: string;
  concurrency: number;
  ratePerMin: number;
  paused: boolean;
  counts: StatusCounts;
}

export interface Job {
  _id: string;
  queueId: string;
  queueName?: string;
  type: JobType;
  payload: Record<string, unknown>;
  priority: number;
  status: JobStatus;
  attempts: number;
  attemptLimit?: number;
  maxAttempts: number;
  backoff: number;
  runAt: string;
  createdAt: string;
  finishedAt?: string | null;
  lockedBy?: string | null;
  lockExpiresAt?: string | null;
  idempotencyKey?: string;
  result?: unknown;
  lastError?: { message: string; stack?: string } | null;
}

export interface JobLog {
  _id: string;
  attempt: number;
  level: 'info' | 'warn' | 'error';
  message: string;
  ts: string;
}

export interface Schedule {
  _id: string;
  name: string;
  queueId: string;
  cron: string;
  nextRunAt: string;
  enabled: boolean;
  jobTemplate: Omit<EnqueueInput, 'runAt' | 'idempotencyKey'>;
}

export interface ActivityPoint {
  time: string;
  completed: number;
  dead: number;
}
export interface Overview {
  queues: Queue[];
  counts: StatusCounts;
  activity: ActivityPoint[];
  recentJobs: Job[];
}
