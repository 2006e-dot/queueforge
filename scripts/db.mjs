// Starts a local MongoDB on 127.0.0.1:27017 as single-node replica set "rs0" (transactions need a
// replica set). Data is kept in .tooling/mongo-data between runs. Stop with Ctrl+C.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MongoClient } from 'mongodb';

const binary = resolve('.tooling/mongodb-binaries/mongod-x64-win32-8.2.1.exe');
const dbPath = resolve('.tooling/mongo-data');
mkdirSync(dbPath, { recursive: true });

const mongod = spawn(binary, ['--port', '27017', '--bind_ip', '127.0.0.1', '--replSet', 'rs0', '--dbpath', dbPath, '--quiet'], {
  stdio: ['ignore', 'ignore', 'inherit'],
});
mongod.once('exit', (code) => {
  console.info(code ? `MongoDB exited with code ${code} (is port 27017 already in use?)` : 'MongoDB stopped');
  process.exit(code ?? 0);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => mongod.kill());

const uri = 'mongodb://127.0.0.1:27017/?directConnection=true';
let client;
for (let attempt = 0; ; attempt++) {
  // A client whose first connection failed is closed for good, so each try uses a new one.
  client = new MongoClient(uri, { serverSelectionTimeoutMS: 1000 });
  try {
    await client.db('admin').command({ ping: 1 });
    break;
  } catch (error) {
    await client.close();
    if (attempt > 30) throw error;
    await delay(500);
  }
}
try {
  await client.db('admin').command({ replSetGetStatus: 1 });
} catch (error) {
  if (error.code !== 94) throw error; // 94 = NotYetInitialized: first run on a fresh data folder
  await client.db('admin').command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: '127.0.0.1:27017' }] } });
}
await client.close();
console.info('MongoDB ready on mongodb://127.0.0.1:27017 (data in .tooling/mongo-data). Leave this terminal open.');
