import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { type ErrorRequestHandler } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import swagger from 'swagger-ui-express';
import { ZodError } from 'zod';
import { enqueueSchema, queueNameSchema } from '@queueforge/shared';
import { databaseReady, JobModel, ProjectModel, QueueModel } from '@queueforge/shared/db';
import { enqueueJob } from '@queueforge/shared/jobs';
import { auth, hash, newApiKey } from './auth.js';
import { dashboard } from './dashboard.js';
import type { AgentProcess } from './agent-process.js';
import { createInvestigationsRouter } from './investigations.js';
import { bearer, HttpError, objectId, userId } from './http.js';
import { openapi } from './openapi.js';
import { projectSchema, jobStatuses } from '@queueforge/shared';

interface AppOptions {
  secret: string;
  webOrigin: string | string[];
  secureCookie?: boolean;
  metricsToken?: string;
  webDirectory?: string;
  trustProxy?: number;
  agent: AgentProcess;
}

const projectView = (project: { _id: unknown; name: string; apiKeyPrefix: string }) => ({
  _id: project._id, name: project.name, apiKeyPrefix: project.apiKeyPrefix,
});

export function createApp(options: AppOptions) {
  const app = express();
  app.disable('x-powered-by');
  if (options.trustProxy) app.set('trust proxy', options.trustProxy);
  app.use(helmet({ contentSecurityPolicy: {
    directives: { upgradeInsecureRequests: options.secureCookie ? [] : null },
  } }));
  const allowedOrigins = [options.webOrigin].flat();
  app.use(cors({ origin: allowedOrigins, credentials: true }));
  app.use(express.json({ limit: '128kb' }));
  app.use(cookieParser());

  app.get('/api/health', (_request, response) => {
    const ready = databaseReady();
    response.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'unavailable' });
  });

  app.get('/api/openapi.json', (_request, response) => response.json(openapi));
  app.use('/docs', swagger.serve, swagger.setup(null, { swaggerOptions: { url: '/api/openapi.json' } }));

  const { router, requireUser } = auth(options.secret, options.secureCookie ?? false);
  app.use('/api/auth', (request, response, next) => {
    const origin = request.get('origin');
    if (origin && !allowedOrigins.includes(origin)) throw new HttpError(403, 'Origin is not allowed');
    response.set('Cache-Control', 'no-store');
    next();
  }, router);

  app.get('/api/projects', requireUser, async (_request, response) => {
    const projects = await ProjectModel.find({ ownerId: userId(response) }).sort({ createdAt: 1 }).lean();
    response.json(projects.map(projectView));
  });

  app.post('/api/projects', requireUser, async (request, response) => {
    const { name } = projectSchema.parse(request.body);
    const apiKey = newApiKey();
    const project = await ProjectModel.create({
      name, ownerId: userId(response), apiKeyHash: hash(apiKey), apiKeyPrefix: apiKey.slice(0, 11),
    });
    response.set('Cache-Control', 'no-store').status(201).json({ project: projectView(project), apiKey });
  });

  const projectRoutes = express.Router();
  projectRoutes.use('/investigations', createInvestigationsRouter(options.agent));
  projectRoutes.use(dashboard);

  app.use('/api/projects/:projectId', requireUser, async (request, response, next) => {
    const project = await ProjectModel.findOne({ _id: objectId(request.params.projectId), ownerId: userId(response) }).lean();
    if (!project) throw new HttpError(404, 'Project not found');
    response.locals.project = project;
    next();
  }, projectRoutes);

  app.post('/api/v1/queues/:name/jobs', async (request, response) => {
    const apiKey = request.get('x-api-key') ?? bearer(request);
    if (!apiKey || !/^qf_[\w-]{43}$/.test(apiKey)) throw new HttpError(401, 'A valid project API key is required');
    const project = await ProjectModel.findOne({ apiKeyHash: hash(apiKey) }).lean();
    if (!project) throw new HttpError(401, 'A valid project API key is required');

    const queue = await QueueModel.findOne({ projectId: project._id, name: queueNameSchema.parse(request.params.name) }).lean();
    if (!queue) throw new HttpError(404, 'Queue not found');

    const { job, created } = await enqueueJob(queue._id, enqueueSchema.parse(request.body));
    response.status(created ? 201 : 200).json({ id: job.id, status: job.status, created, runAt: job.runAt });
  });

  app.get('/metrics', async (request, response) => {
    if (!options.metricsToken) throw new HttpError(404, 'Endpoint not found');
    if (!timingSafeEqual(Buffer.from(hash(bearer(request) ?? '')), Buffer.from(hash(options.metricsToken)))) {
      throw new HttpError(401, 'A valid scrape token is required');
    }
    const [queues, jobs] = await Promise.all([
      QueueModel.countDocuments(),
      JobModel.aggregate<{ _id: string; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);
    const counts = new Map(jobs.map((job) => [job._id, job.count]));
    response.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8').send([
      '# HELP queueforge_queues Number of configured queues.',
      '# TYPE queueforge_queues gauge',
      'queueforge_queues ' + queues,
      '# HELP queueforge_jobs Number of jobs in each current state.',
      '# TYPE queueforge_jobs gauge',
      ...jobStatuses.map((status) => 'queueforge_jobs{status="' + status + '"} ' + (counts.get(status) ?? 0)),
      '',
    ].join('\n'));
  });

  app.use('/api', (_request, _response, next) => next(new HttpError(404, 'Endpoint not found')));
  if (options.webDirectory && existsSync(join(options.webDirectory, 'index.html'))) {
    app.use(express.static(options.webDirectory, { index: false, maxAge: '1h' }));
    app.get('/{*path}', (_request, response) => response.sendFile(join(options.webDirectory!, 'index.html')));
  }
  app.use((_request, _response, next) => next(new HttpError(404, 'Endpoint not found')));

  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) return next(error);
    if (error instanceof HttpError) {
      response.status(error.status).json({ error: error.message });
    } else if (error instanceof ZodError) {
      response.status(400).json({
        error: error.issues.map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': ')).join('; '),
      });
    } else if (error instanceof Error && 'status' in error && (error.status === 400 || error.status === 413)) {
      response.status(error.status).json({ error: error.status === 413 ? 'Request body exceeds 128 KB' : 'Invalid request body' });
    } else {
      console.error(error);
      response.status(500).json({ error: 'An unexpected error occurred' });
    }
  };
  app.use(errors);
  return app;
}
