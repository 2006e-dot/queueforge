import { connectDatabase, Types } from '@queueforge/shared/db';
import { claimJob } from '@queueforge/shared/jobs';

await connectDatabase(process.env.MONGODB_URI);
const job = await claimJob(new Types.ObjectId(process.argv[2]), 'crashed-worker', 1200);
process.send({ id: job && String(job._id) });
setInterval(() => {}, 10_000);
