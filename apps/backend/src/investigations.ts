import { Router } from 'express';
import { z } from 'zod';
import type { AgentProcess } from './agent-process.js';
import { objectId, project } from './http.js';

const inputSchema = z.object({
  jobId: z.string().regex(/^[\da-f]{24}$/i),
  question: z.string().trim().min(1).max(400),
});

export function createInvestigationsRouter(agent: AgentProcess) {
  const router = Router();

  router.post('/', async (request, response) => {
    const { jobId, question } = inputSchema.parse(request.body);
    const result = await agent.request('start', {
      project_id: String(project(response)._id), job_id: String(objectId(jobId)), question,
    });
    response.status(201).json(result);
  });

  router.get('/:id', async (request, response) => {
    response.json(await agent.request('read', {
      project_id: String(project(response)._id), investigation_id: String(objectId(request.params.id)),
    }));
  });

  router.post('/:id/decision', async (request, response) => {
    const { approved } = z.object({ approved: z.boolean() }).parse(request.body);
    response.json(await agent.request('decision', {
      project_id: String(project(response)._id), investigation_id: String(objectId(request.params.id)), approved,
    }));
  });

  return router;
}
