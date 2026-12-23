import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { type IncomingMessage, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import type { TestContext } from 'node:test';
import type { LookedUp, Receipt } from '../../src/engine/types.ts';
import { endWithParent } from './orphan.ts';

/**
 * The outside, as a process of its own, so that its count outlives a daemon that is killed. Each client has its own
 * count, and can switch the look-up off.
 */
export interface Done {
  key: string;
  text: string;
}
interface Client {
  canLook: boolean;
  done: Done[];
}

async function bodyOf(req: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const part of req) text += String(part);
  return text === '' ? {} : JSON.parse(text);
}

function serve(): void {
  const clients = new Map<string, Client>();
  const server = createServer((req, res) => {
    void (async () => {
      const [, name = '', what = ''] = (req.url ?? '').split('/');
      const client = clients.get(name) ?? { canLook: true, done: [] };
      clients.set(name, client);
      const body = (await bodyOf(req)) as { key: string; text: string; canLook: boolean };
      let answer: unknown = null;
      if (what === 'effect') {
        client.done.push({ key: body.key, text: body.text });
        answer = client.done.length;
      } else if (what === 'look')
        answer = !client.canLook
          ? 'unknown'
          : client.done.some((d) => d.key === body.key)
            ? 'applied'
            : 'not_applied';
      else if (what === 'set') client.canLook = body.canLook;
      else if (what === 'done') answer = client.done;
      res.end(JSON.stringify(answer));
    })();
  });
  server.listen(0, '127.0.0.1', () => console.log((server.address() as AddressInfo).port));
}
if (import.meta.main) {
  endWithParent();
  serve();
}

export interface CountingService {
  effect(key: string, text: string, at: number): Promise<Receipt>;
  look(key: string): Promise<LookedUp>;
  setLook(canLook: boolean): Promise<void>;
  done(): Promise<Done[]>;
}

export function serviceAt(port: string, client: string): CountingService {
  const call = async <T>(what: string, body: object = {}): Promise<T> => {
    const answer = await fetch(`http://127.0.0.1:${port}/${client}/${what}`, {
      ...{ method: 'POST', body: JSON.stringify(body) },
    });
    return (await answer.json()) as T;
  };
  return {
    effect: async (key, text, at) => ({
      level: 'submitted',
      ref: { n: await call<number>('effect', { key, text }) },
      at,
    }),
    look: (key) => call<LookedUp>('look', { key }),
    setLook: async (canLook) => void (await call('set', { canLook })),
    done: () => call<Done[]>('done'),
  };
}

/** Starts the service for a test and answers its port. */
export async function startService(t: TestContext): Promise<string> {
  const env = { ...process.env };
  delete env['NODE_TEST_CONTEXT'];
  const p: ChildProcess = spawn(process.execPath, [import.meta.filename], {
    env,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => p.kill('SIGKILL'));
  if (p.stdout === null) throw new Error('no output');
  const [port] = (await once(createInterface(p.stdout), 'line')) as [string];
  return port;
}
