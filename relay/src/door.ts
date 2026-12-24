import {
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
  createServer,
  request,
} from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Admission } from './keys.ts';

const LOOPBACK = '127.0.0.1';
/** 64 keys with their frame take about 5 KB. */
const MAX_BODY = 8192;
/** Two people with a few devices each hold about ten. */
export const MAX_SOCKETS = 200;
/** What the relay answers besides its WebSocket: the probes of the endpoints. */
const PROBES = new Set(['/ping', '/generate_204']);

const pathOf = (req: IncomingMessage): string => (req.url ?? '').split('?')[0] ?? '';

function answer(res: ServerResponse, status: number, text = ''): void {
  res.writeHead(status, { 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' });
  res.end(text);
}

function listen(server: Server, port: number, host?: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

async function bodyOf(req: IncomingMessage): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BODY) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const header = (req: IncomingMessage, name: string): string => {
  const value = req.headers[name];
  return typeof value === 'string' ? value : '';
};

const guarded =
  (work: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void): RequestListener =>
  (req, res) => {
    void (async () => work(req, res))().catch(() => res.destroy());
  };

/** The relay asks here, on loopback, whether a key may connect. Only the word `true` lets it in. */
export function openCheck(admission: Admission, port: number): Promise<Server> {
  const server = createServer((req, res) => {
    answer(res, 200, String(admission.admits(header(req, 'x-iroh-endpoint-id').toLowerCase())));
  });
  return listen(server, port, LOOPBACK);
}

/** The only public port. It takes key lists itself and hands the rest that is known to the relay. */
export function openDoor(o: { admission: Admission; port: number; relayPort: number }): Promise<Server> {
  const pass = (res: ServerResponse, path: string): void => {
    const up = request({ host: LOOPBACK, port: o.relayPort, path, timeout: 5000 }, (from) => {
      res.writeHead(from.statusCode ?? 502, from.headers);
      from.pipe(res);
    });
    up.on('timeout', () => up.destroy());
    up.on('error', () => (res.headersSent ? res.destroy() : answer(res, 503)));
    up.end();
  };
  const server = createServer(
    guarded(async (req, res) => {
      const path = pathOf(req);
      if (req.method === 'POST' && path === '/keys') {
        const body = await bodyOf(req);
        const taken =
          body !== null &&
          o.admission.take(header(req, 'x-xinu-host'), header(req, 'x-xinu-signature'), body);
        answer(res, taken ? 204 : 403);
        return;
      }
      if (req.method === 'GET' && path === '/healthz') pass(res, '/healthz');
      else if (req.method === 'GET' && PROBES.has(path)) pass(res, path);
      else answer(res, 404);
    }),
  );
  server.headersTimeout = 5000;
  server.requestTimeout = 10_000;
  server.maxConnections = MAX_SOCKETS;
  server.on('upgrade', (req: IncomingMessage, outside: Duplex, first: Buffer) => {
    outside.on('error', () => outside.destroy());
    if (pathOf(req) !== '/relay') {
      outside.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    // The head goes on without the addresses that the edge adds to it.
    const kept = Object.entries(req.headers).filter(([name]) => !/^(x-|forwarded|via|cf-)/.test(name));
    const lines = kept.map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(', ') : value}`);
    const inside = connect(o.relayPort, LOOPBACK, () => {
      inside.write(`GET ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      inside.write(first);
      inside.pipe(outside);
      outside.pipe(inside);
    });
    inside.setNoDelay(true);
    inside.on('error', () => outside.destroy());
    inside.on('close', () => outside.destroy());
    outside.on('close', () => inside.destroy());
  });
  return listen(server, o.port);
}
