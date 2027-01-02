import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { WireServer } from './scripted-provider/wire-server.ts';

/** A folder that only this account can open, with a path short enough for a socket and no link in it. */
export function ownFolder(t: TestContext): string {
  const root = mkdtempSync(join(realpathSync('/tmp'), 'xinu-m-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'own');
  mkdirSync(folder, { mode: 0o700 });
  chmodSync(folder, 0o700);
  return folder;
}

export interface ModelSocket {
  close(): Promise<void>;
  /** How many connections it took. */
  opened(): number;
}
/** A model server on a socket, as a program of the owner's own is: the scripted provider answers behind it. */
export async function modelOnSocket(
  t: TestContext,
  path: string,
  server: WireServer,
  wire: 'openai_compatible' | 'anthropic' = 'openai_compatible',
  usage?: () => unknown,
): Promise<ModelSocket> {
  const { port, pathname } = new URL(server.baseUrl(wire));
  let opened = 0;
  const http = createServer((req, res) => {
    const { method, headers } = req;
    if (method === 'GET' && req.url === '/usage') {
      const body = usage?.();
      res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }
    const at = pathname.replace(/\/v1$/, '') + (req.url ?? '');
    const onward = request({ host: '127.0.0.1', port, path: at, method, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    onward.on('error', () => res.destroy());
    req.pipe(onward);
  });
  http.on('connection', () => opened++);
  http.listen(path);
  await once(http, 'listening');
  const close = async (): Promise<void> => {
    if (!http.listening) return;
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
  };
  t.after(close);
  return { close, opened: () => opened };
}
