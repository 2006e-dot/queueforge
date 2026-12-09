import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connectDatabase, disconnectDatabase } from '@queueforge/shared/db';
import { AgentProcess } from './agent-process.js';
import { createApp } from './app.js';

const {
  MONGODB_URI = 'mongodb://127.0.0.1:27017/queueforge?replicaSet=rs0&directConnection=true',
  JWT_SECRET = 'local-development-secret-change-before-deployment',
  WEB_ORIGIN = process.env.RENDER_EXTERNAL_URL ?? 'http://localhost:5173',
  NODE_ENV,
  PORT = '4000',
  COOKIE_SECURE,
  METRICS_TOKEN,
} = process.env;

const exampleSecrets = new Set([
  'local-development-secret-change-before-deployment',
  'local-compose-only-change-before-deployment-3d16',
]);
if (NODE_ENV === 'production' && (JWT_SECRET.length < 32 || exampleSecrets.has(JWT_SECRET))) {
  throw new Error('Set JWT_SECRET to a unique production secret of at least 32 characters');
}
// WEB_ORIGIN may list several comma-separated origins (for example a Vercel frontend and the Render URL).
const origins = [...new Set([...WEB_ORIGIN.split(','), process.env.RENDER_EXTERNAL_URL ?? '']
  .map((value) => value.trim()).filter(Boolean).map((value) => new URL(value).origin))];
const secureCookie = COOKIE_SECURE === undefined ? NODE_ENV === 'production' : COOKIE_SECURE === 'true';
await connectDatabase(MONGODB_URI);
const agent = new AgentProcess(MONGODB_URI);
const app = createApp({
  agent,
  secret: JWT_SECRET,
  webOrigin: origins,
  secureCookie,
  metricsToken: METRICS_TOKEN,
  trustProxy: NODE_ENV === 'production' ? 1 : undefined,
  webDirectory: fileURLToPath(new URL('../../frontend/dist/', import.meta.url)),
});
const server = app.listen(Number(PORT), '0.0.0.0', () => console.info('QueueForge API listening on port %s', PORT));

// Hosts without a separate background-worker service (such as Render's free plan) can set RUN_WORKER=true
// to run the job worker as a child process of the API. It is restarted if it exits unexpectedly.
let worker: ChildProcess | undefined;
let stopping = false;
function startWorker() {
  worker = fork(fileURLToPath(new URL('../../worker/dist/index.js', import.meta.url)), [], {
    env: { ...process.env, MONGODB_URI },
  });
  worker.once('exit', (code, signal) => {
    if (stopping) return;
    console.error('Embedded worker exited (%s); restarting in 2 seconds', signal ?? code);
    setTimeout(startWorker, 2000).unref();
  });
}
if (process.env.RUN_WORKER === 'true') startWorker();

function shutdown() {
  stopping = true;
  worker?.kill('SIGTERM');
  agent.close();
  const deadline = setTimeout(() => server.closeAllConnections(), 4000).unref();
  server.close(async () => {
    clearTimeout(deadline);
    await disconnectDatabase();
  });
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
