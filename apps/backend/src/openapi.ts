import { z } from 'zod';
import { enqueueSchema } from '@queueforge/shared';

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});
const acceptedResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/AcceptedJob' } } },
});

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'QueueForge API',
    version: '1.0.0',
    description: 'Enqueue background work using a project API key. Manage projects, queues and schedules in the dashboard.',
  },
  servers: [{ url: '/' }],
  paths: {
    '/api/health': {
      get: { summary: 'Check service readiness', responses: { 200: { description: 'Ready' }, 503: { description: 'Database unavailable' } } },
    },
    '/api/v1/queues/{name}/jobs': {
      post: {
        summary: 'Enqueue a job',
        operationId: 'enqueueJob',
        description: 'Idempotency keys are scoped to a single queue. Replays return the existing job and its current status.',
        security: [{ projectKey: [] }],
        parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': {
            schema: z.toJSONSchema(enqueueSchema, { target: 'draft-2020-12', io: 'input' }),
            example: { type: 'generate-report', payload: { report: 'weekly-summary' }, priority: 5, idempotencyKey: 'weekly-2026-12-08' },
          } },
        },
        responses: {
          200: acceptedResponse('An existing job matched the idempotency key'),
          201: acceptedResponse('A new job was accepted'),
          400: errorResponse('Invalid request'),
          401: errorResponse('Missing or invalid project key'),
          404: errorResponse('Queue not found'),
          413: errorResponse('Request exceeds 128 KB'),
        },
      },
    },
  },
  components: {
    securitySchemes: { projectKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' } },
    schemas: {
      Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } },
      AcceptedJob: {
        type: 'object', required: ['id', 'status', 'created', 'runAt'],
        properties: {
          id: { type: 'string' }, status: { type: 'string' }, created: { type: 'boolean' },
          runAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
};
