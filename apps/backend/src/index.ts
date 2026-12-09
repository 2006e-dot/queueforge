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
const origin = new URL(WEB_ORIGIN).origin;
const secureCookie = COOKIE_SECURE === undefined ? NODE_ENV === 'production' : COOKIE_SECURE === 'true';
await connectDatabase(MONGODB_URI);
const agent = new AgentProcess(MONGODB_URI);
const app = createApp({
  agent,
  secret: JWT_SECRET,
  webOrigin: origin,
  secureCookie,
  metricsToken: METRICS_TOKEN,
  trustProxy: NODE_ENV === 'production' ? 1 : undefined,
  webDirectory: fileURLToPath(new URL('../../frontend/dist/', import.meta.url)),
});
const server = app.listen(Number(PORT), '0.0.0.0', () => console.info('QueueForge API listening on port %s', PORT));

function shutdown() {
  agent.close();
  const deadline = setTimeout(() => server.closeAllConnections(), 4000).unref();
  server.close(async () => {
    clearTimeout(deadline);
    await disconnectDatabase();
  });
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
