import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { HttpError } from './http.js';

const entry = fileURLToPath(new URL('../agent/', import.meta.url));
const localPython = fileURLToPath(new URL(
  process.platform === 'win32' ? '../../../.tooling/agent-venv/Scripts/python.exe' : '../../../.tooling/agent-venv/bin/python',
  import.meta.url,
));
const responseSchema = z.object({
  id: z.number(),
  result: z.unknown().optional(),
  error: z.string().optional(),
  status: z.number().int().min(400).max(599).optional(),
});

type AgentChild = ChildProcessByStdio<Writable, Readable, null>;

interface Pending {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

export class AgentProcess {
  private child?: AgentChild;
  private nextId = 0;
  private closed = false;
  private pending = new Map<number, Pending>();

  constructor(private readonly mongoUri: string) {}

  private launch() {
    const interpreter = process.env.AGENT_PYTHON || (existsSync(localPython)
      ? localPython : process.platform === 'win32' ? 'python' : 'python3');
    const child = spawn(interpreter, ['-X', 'utf8', '-u', entry], {
      env: { ...process.env, MONGODB_URI: this.mongoUri, PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
    });
    this.child = child;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      try {
        const response = responseSchema.parse(JSON.parse(line));
        const waiting = this.pending.get(response.id);
        if (this.child !== child || !waiting) return;
        this.pending.delete(response.id);
        clearTimeout(waiting.timeout);
        if (response.error) waiting.reject(new HttpError(response.status ?? 500, response.error));
        else waiting.resolve(response.result);
      } catch {
        this.fail(child);
      }
    });
    child.once('error', () => this.fail(child));
    child.once('close', () => this.fail(child));
    child.stdin.on('error', () => this.fail(child));
    return child;
  }

  private fail(child: AgentChild) {
    if (this.child !== child) return;
    this.child = undefined;
    for (const request of this.pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new HttpError(503, 'The Python agent is unavailable. Check the backend logs.'));
    }
    this.pending.clear();
    child.kill();
  }

  request(operation: 'start' | 'read' | 'decision', args: Record<string, string | boolean>) {
    if (this.closed) throw new HttpError(503, 'The Python agent is shutting down');
    if (this.pending.size >= 12) throw new HttpError(503, 'The Python agent is busy. Try again shortly.');
    const child = this.child ?? this.launch();
    const id = ++this.nextId;
    return new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.fail(child);
      }, 75_000).unref();
      this.pending.set(id, { resolve, reject, timeout });
      child.stdin.write(JSON.stringify({ id, operation, args }) + '\n');
    });
  }

  close() {
    this.closed = true;
    if (this.child) this.fail(this.child);
  }
}
