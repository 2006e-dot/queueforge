import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';

export async function temporaryMongo() {
  const tmp = resolve('.tooling/tmp');
  await mkdir(tmp, { recursive: true });
  const binaries = resolve('.tooling/mongodb-binaries');
  Object.assign(process.env, { TMPDIR: tmp, TEMP: tmp, TMP: tmp, MONGOMS_DOWNLOAD_DIR: binaries });
  return MongoMemoryReplSet.create({
    binary: { version: '8.2.1', downloadDir: binaries },
    replSet: { name: 'rs0', count: 1, storageEngine: 'wiredTiger' },
  });
}
