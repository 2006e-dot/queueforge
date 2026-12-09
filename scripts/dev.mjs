import { spawnSync } from 'node:child_process';
import concurrently from 'concurrently';
import { temporaryMongo } from './mongo-fixture.mjs';

const build = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'build:server'], {
  stdio: 'inherit',
});
if (build.error || build.status !== 0) {
  throw build.error ?? new Error('Server build failed');
}

const mongo = process.argv.includes('--local') ? await temporaryMongo() : null;
const env = mongo ? { MONGODB_URI: mongo.getUri('queueforge_local') } : {};
const commands = [
  { name: 'types', command: 'npm run watch:server' },
  { name: 'api', command: 'npm run dev -w @queueforge/backend' },
  { name: 'worker', command: 'npm run dev -w @queueforge/worker' },
  { name: 'web', command: 'npm run dev -w @queueforge/frontend' },
];
try {
  const { result } = concurrently(commands.map((command) => ({ ...command, env })), {
    killOthersOn: ['failure', 'success'],
  });
  await result;
} catch {
  process.exitCode = 1;
} finally {
  await mongo?.stop();
}
