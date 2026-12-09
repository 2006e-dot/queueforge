import { connectDatabase, disconnectDatabase, JobModel, Types } from '@queueforge/shared/db';
import { temporaryMongo } from './mongo-fixture.mjs';

const mongo = await temporaryMongo();
try {
  await connectDatabase(mongo.getUri('queueforge_explain'));
  const queues = Array.from({ length: 12 }, () => new Types.ObjectId());
  const target = queues[0];
  const runAt = new Date(Date.now() - 60_000);

  for (let offset = 0; offset < 30_000; offset += 1000) {
    await JobModel.insertMany(Array.from({ length: 1000 }, (_, index) => {
      const item = offset + index;
      return {
        queueId: queues[item % queues.length], type: 'generate-report',
        status: item % 7 === 0 ? 'queued' : 'completed',
        priority: item % 97, runAt, attempts: 0, maxAttempts: 1, attemptLimit: 1,
      };
    }));
  }

  const query = () => JobModel.find({ queueId: target, status: 'queued', runAt: { $lte: new Date() } })
    .sort({ priority: -1, runAt: 1, _id: 1 }).limit(1);
  const result = [];
  for (const [name, hint] of [['Collection scan', { $natural: 1 }], ['Compound index', 'queue_claim']]) {
    const { executionStats } = await query().hint(hint).explain('executionStats');
    result.push({
      plan: name, returned: executionStats.nReturned, documentsExamined: executionStats.totalDocsExamined,
      keysExamined: executionStats.totalKeysExamined, executionMs: executionStats.executionTimeMillis,
    });
  }
  console.table(result);
} finally {
  await disconnectDatabase();
  await mongo.stop();
}
