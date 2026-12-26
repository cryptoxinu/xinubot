import {
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
  createServer,
  request,
} from 'node:http';
import { type Socket, connect } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Admission } from './keys.ts';
import type { Meter } from './meter.ts';
import { Proof } from './proof.ts';
import type { Strangers } from './strangers.ts';

const LOOPBACK = '127.0.0.1';
/** 64 keys with their frame take about 5 KB. */
const MAX_BODY = 8192;
/** Two people with a few devices each hold about ten. */
export const MAX_SOCKETS = 200;
/** Of these, so many may still owe the proof of their key, and so many from one address. */
export const MAX_UNPROVEN = 32;
export const MAX_UNPROVEN_EACH = 8;
const PROOF_MS = 10_000;
const COUNT_MS = 1000;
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

/** The platform's front names the caller here and overwrites what the caller wrote itself. */
const callerOf = (req: IncomingMessage): string =>
  header(req, 'x-real-ip') || (req.socket.remoteAddress ?? '');

interface Line {
  outside: Socket;
  from: string;
  isProven: boolean;
  counted: number;
}

/**
 * The only public port. It takes key lists itself and hands the rest that is known to the relay. It counts what goes out
 * and ends every connection when the month's limit is reached.
 */
export function openDoor(o: {
  admission: Admission;
  meter: Meter;
  strangers: Strangers;
  port: number;
  relayPort: number;
  proofMs?: number;
}): Promise<Server> {
  const lines = new Set<Line>();
  const count = (line: Line): void => {
    const sent = line.outside.bytesWritten;
    o.meter.add(sent - line.counted);
    line.counted = sent;
  };
  const countAll = (): void => {
    lines.forEach(count);
    if (o.meter.isUsedUp) for (const line of lines) line.outside.destroy();
  };
  const isFull = (from: string): boolean => {
    const unproven = [...lines].filter((l) => !l.isProven);
    return (
      unproven.length >= MAX_UNPROVEN || unproven.filter((l) => l.from === from).length >= MAX_UNPROVEN_EACH
    );
  };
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
      if (!o.strangers.mayAsk(callerOf(req))) {
        res.destroy();
        return;
      }
      if (req.method === 'POST' && path === '/keys') {
        const body = await bodyOf(req);
        const list =
          body && o.admission.take(header(req, 'x-xinu-host'), header(req, 'x-xinu-signature'), body);
        if (list === null) {
          answer(res, 403);
          return;
        }
        if (list.used !== undefined) o.meter.resume(list.used);
        countAll();
        answer(res, 200, JSON.stringify({ ...o.meter.used, limit: o.meter.limit }));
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
  const counting = setInterval(countAll, COUNT_MS);
  counting.unref();
  server.on('close', () => clearInterval(counting));
  server.on('upgrade', (req: IncomingMessage, stream: Duplex, first: Buffer) => {
    // The server of `node:http` has no other kind.
    const outside = stream as Socket;
    outside.on('error', () => outside.destroy());
    const from = callerOf(req);
    if (o.meter.isUsedUp || isFull(from) || !o.strangers.mayAsk(from)) {
      outside.destroy();
      return;
    }
    if (pathOf(req) !== '/relay') {
      outside.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    const line: Line = { outside, from, isProven: false, counted: outside.bytesWritten };
    lines.add(line);
    // The head goes on without the addresses that the edge adds to it.
    const kept = Object.entries(req.headers).filter(([name]) => !/^(x-|forwarded|via|cf-)/.test(name));
    const heads = kept.map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(', ') : value}`);
    const inside = connect(o.relayPort, LOOPBACK, () => {
      inside.write(`GET ${req.url} HTTP/1.1\r\n${heads.join('\r\n')}\r\n\r\n`);
      inside.write(first);
      inside.pipe(outside);
      outside.pipe(inside);
    });
    inside.setNoDelay(true);
    const proof = new Proof();
    const late = setTimeout(() => outside.destroy(), o.proofMs ?? PROOF_MS);
    const listen = (piece: Buffer): void => {
      const word = proof.read(piece);
      if (word === null) return;
      clearTimeout(late);
      inside.off('data', listen);
      line.isProven = word === 'admitted';
      // The pipe writes the refusal first.
      if (word === 'refused') setImmediate(() => outside.end());
    };
    inside.on('data', listen);
    inside.on('error', () => outside.destroy());
    inside.on('close', () => outside.destroySoon());
    outside.on('close', () => {
      clearTimeout(late);
      count(line);
      lines.delete(line);
      inside.destroy();
    });
  });
  return listen(server, o.port);
}
