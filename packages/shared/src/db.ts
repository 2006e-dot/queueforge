import mongoose, { Schema, Types } from 'mongoose';
import { jobStatuses, jobTypes, type EnqueueInput, type JobStatus, type JobType } from './contracts.js';

const id = Schema.Types.ObjectId;
const mixed = Schema.Types.Mixed;

export interface UserRecord { email: string; passwordHash: string; secretKeyHash?: string; passwordChangedAt?: Date; createdAt: Date }
export interface SessionRecord { userId: Types.ObjectId; tokenHash: string; expiresAt: Date }
export interface ProjectRecord {
  ownerId: Types.ObjectId;
  name: string;
  apiKeyHash: string;
  apiKeyPrefix: string;
  createdAt: Date;
}
export interface QueueRecord {
  projectId: Types.ObjectId;
  name: string;
  concurrency: number;
  ratePerMin: number;
  paused: boolean;
  activeCount: number;
  tokens: number;
  tokenUpdatedAt: Date;
  createdAt: Date;
}
export interface JobRecord {
  queueId: Types.ObjectId;
  type: JobType;
  payload: Record<string, unknown>;
  priority: number;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  attemptLimit: number;
  backoff: number;
  runAt: Date;
  lockedBy?: string | null;
  lockToken?: string | null;
  lockExpiresAt?: Date | null;
  idempotencyKey?: string;
  result?: unknown;
  lastError?: { message: string; stack?: string } | null;
  createdAt: Date;
  finishedAt?: Date | null;
}
export interface JobLogRecord {
  jobId: Types.ObjectId;
  attempt: number;
  level: 'info' | 'warn' | 'error';
  message: string;
  ts: Date;
}
export interface ScheduleRecord {
  queueId: Types.ObjectId;
  name: string;
  cron: string;
  jobTemplate: Omit<EnqueueInput, 'runAt' | 'idempotencyKey'>;
  nextRunAt: Date;
  enabled: boolean;
  createdAt: Date;
}

const user = new Schema<UserRecord>({
  email: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  // SHA-256 of the per-user secret key. The plain key is shown to the user once and never stored.
  secretKeyHash: { type: String },
  passwordChangedAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false });

const session = new Schema<SessionRecord>({
  userId: { type: id, required: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false });

const project = new Schema<ProjectRecord>({
  ownerId: { type: id, required: true, index: true },
  name: { type: String, required: true },
  apiKeyHash: { type: String, required: true, unique: true },
  apiKeyPrefix: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false });

const queue = new Schema<QueueRecord>({
  projectId: { type: id, required: true },
  name: { type: String, required: true },
  concurrency: { type: Number, default: 4 },
  ratePerMin: { type: Number, default: 0 },
  paused: { type: Boolean, default: false },
  activeCount: { type: Number, default: 0 },
  tokens: { type: Number, default: 0 },
  tokenUpdatedAt: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false });
queue.index({ projectId: 1, name: 1 }, { unique: true });
queue.index({ paused: 1, _id: 1 });

const job = new Schema<JobRecord>({
  queueId: { type: id, required: true },
  type: { type: String, enum: jobTypes, required: true },
  payload: { type: mixed, default: {} },
  priority: { type: Number, default: 0 },
  status: { type: String, enum: jobStatuses, required: true },
  attempts: { type: Number, default: 0 },
  maxAttempts: { type: Number, default: 3 },
  attemptLimit: { type: Number, required: true },
  backoff: { type: Number, default: 1000 },
  runAt: { type: Date, required: true },
  lockedBy: String,
  lockToken: String,
  lockExpiresAt: Date,
  idempotencyKey: String,
  result: mixed,
  lastError: { type: mixed },
  createdAt: { type: Date, default: Date.now },
  finishedAt: Date,
}, { versionKey: false, minimize: false });
job.index({ queueId: 1, status: 1, priority: -1, runAt: 1, _id: 1 }, { name: 'queue_claim' });
job.index({ queueId: 1, idempotencyKey: 1 }, {
  unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } },
});
job.index({ lockExpiresAt: 1 }, { partialFilterExpression: { status: 'active' } });
job.index({ status: 1, runAt: 1 });
job.index({ queueId: 1, createdAt: -1, _id: -1 });
job.index({ queueId: 1, finishedAt: 1 });

const log = new Schema<JobLogRecord>({
  jobId: { type: id, required: true },
  attempt: { type: Number, required: true },
  level: { type: String, enum: ['info', 'warn', 'error'], required: true },
  message: { type: String, required: true },
  ts: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
}, { versionKey: false });
log.index({ jobId: 1, ts: 1 });

const schedule = new Schema<ScheduleRecord>({
  queueId: { type: id, required: true, index: true },
  name: { type: String, required: true },
  cron: { type: String, required: true },
  jobTemplate: { type: mixed, required: true },
  nextRunAt: { type: Date, required: true },
  enabled: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false });
schedule.index({ enabled: 1, nextRunAt: 1 });

export const UserModel = mongoose.model('User', user);
export const SessionModel = mongoose.model('Session', session);
export const ProjectModel = mongoose.model('Project', project);
export const QueueModel = mongoose.model('Queue', queue);
export const JobModel = mongoose.model('Job', job);
export const LogModel = mongoose.model('JobLog', log, 'jobLogs');
export const ScheduleModel = mongoose.model('Schedule', schedule);

const models = [UserModel, SessionModel, ProjectModel, QueueModel, JobModel, LogModel, ScheduleModel] ;

export async function connectDatabase(uri: string) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  const topology = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!topology.setName && topology.msg !== 'isdbgrid') {
    await mongoose.disconnect();
    throw new Error('MongoDB must run as a replica set or sharded cluster for queue transactions');
  }
  await Promise.all(models.map((model) => model.init()));
}

export function transaction<T>(work: (session: mongoose.ClientSession) => Promise<T>) {
  return mongoose.connection.transaction(work);
}

export const disconnectDatabase = () => mongoose.disconnect();
export const databaseReady = () => mongoose.connection.readyState === 1;
export { Types };
