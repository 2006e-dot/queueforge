import { resolve4 } from 'node:dns/promises';
import { request } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import ipaddr from 'ipaddr.js';
import type { ClaimedJob } from '@queueforge/shared/jobs';

async function webhook(job: ClaimedJob, allowedHosts: ReadonlySet<string>, signal: AbortSignal) {
  if (typeof job.payload.url !== 'string') throw new Error('Webhook payload requires a URL');
  const url = new URL(job.payload.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowedHosts.has(url.hostname)) {
    throw new Error('Webhook destination is not an allowed HTTPS host');
  }
  const addresses = await resolve4(url.hostname);
  if (!addresses.length || addresses.some((address) => ipaddr.parse(address).range() !== 'unicast')) {
    throw new Error('Webhook destination must resolve to a public IPv4 address');
  }

  const method: unknown = job.type === 'custom-webhook' ? job.payload.method ?? 'POST' : 'POST';
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') {
    throw new Error('Custom webhook method must be POST, PUT or PATCH');
  }
  const body = JSON.stringify(job.payload.body ?? {});
  return new Promise<{ statusCode: number }>((resolve, reject) => {
    const outgoing = request(url, {
      method,
      family: 4,
      lookup: (_hostname, _options, callback) => callback(null, addresses[0], 4),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'idempotency-key': String(job._id),
      },
    }, (response) => {
      const statusCode = response.statusCode ?? 0;
      response.destroy();
      if (statusCode >= 200 && statusCode < 300) resolve({ statusCode });
      else reject(new Error('Webhook returned HTTP ' + statusCode));
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

export async function runHandler(job: ClaimedJob, allowedHosts: ReadonlySet<string>, signal: AbortSignal) {
  switch (job.type) {
    case 'send-email':
      await delay(180, undefined, { signal });
      if (typeof job.payload.to !== 'string' || !job.payload.to.includes('@')) throw new Error('Email mock requires a recipient address');
      return { simulated: true, recipient: job.payload.to, subject: job.payload.subject ?? '' };
    case 'generate-report': {
      await delay(300, undefined, { signal });
      const rows = Array.isArray(job.payload.rows) ? job.payload.rows : [];
      return { report: job.payload.report ?? 'summary', rowCount: rows.length, generatedAt: new Date().toISOString() };
    }
    case 'resize-image':
      await delay(240, undefined, { signal });
      return { simulated: true, source: job.payload.source ?? null, width: job.payload.width ?? 800 };
    case 'webhook':
    case 'custom-webhook':
      return webhook(job, allowedHosts, signal);
  }
}
