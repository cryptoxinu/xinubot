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
import { Caller } from './caller.ts';
import type { Admission } from './keys.ts';
import type { Meter } from './meter.ts';
import { Proof } from './proof.ts';
import type { Strangers } from './strangers.ts';

const LOOPBACK = '127.0.0.1';
/** 96 keys with their frame take about 7 KB. */
const MAX_BODY = 8192;
/** Two people with a few devices each hold about ten. */
export const MAX_SOCKETS = 200;
/** Of these, so many may still owe the proof of their key, and so many from one address. */
export const MAX_UNPROVEN = 32;
export const MAX_UNPROVEN_EACH = 8;
/** For the proof, and for a removed device to hear that it was. */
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
  /** Whose it is, once the relay has let it in. */
  key: string | null;
  /** On a list. Every other line has the place, the time and the share of a stranger. */
  isListed: boolean;
  counted: number;
  late: NodeJS.Timeout | null;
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
    const others = [...lines].filter((l) => !l.isListed);
    const isCrowded = others.length >= MAX_UNPROVEN && !o.strangers.isKnown(from);
    return isCrowded || others.filter((l) => l.from === from).length >= MAX_UNPROVEN_EACH;
  };
  const endSoon = (line: Line): void => {
    line.late ??= setTimeout(() => line.outside.destroy(), o.proofMs ?? PROOF_MS);
  };
  const stay = (line: Line): void => {
    if (line.late !== null) clearTimeout(line.late);
    line.late = null;
  };
  /** By the lists as they are now: a line may outlive the list that let it in. */
  const place = (line: Line): void => {
    if (line.key === null) return;
    const standing = o.admission.standing(line.key);
    line.isListed = standing === 'listed';
    if (standing === 'unknown') line.outside.destroy();
    else if (standing === 'removed') endSoon(line);
    else {
      stay(line);
      o.strangers.know(line.from);
    }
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
        if (list === null || typeof list === 'string') {
          // The host is told when it is its clock, for the owner can do something about that.
          answer(res, list === 'untimely' ? 409 : 403);
          return;
        }
        o.strangers.know(callerOf(req));
        lines.forEach(place);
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
    const line: Line = {
      ...{ outside, from, key: null, isListed: false, late: null },
      counted: outside.bytesWritten,
    };
    lines.add(line);
    endSoon(line);
    const caller = new Caller();
    // The head goes on without the addresses that the edge adds to it.
    const kept = Object.entries(req.headers).filter(([name]) => !/^(x-|forwarded|via|cf-)/.test(name));
    const heads = kept.map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(', ') : value}`);
    const inside = connect(o.relayPort, LOOPBACK, () => {
      inside.write(`GET ${req.url} HTTP/1.1\r\n${heads.join('\r\n')}\r\n\r\n`);
      inside.write(first);
      caller.read(first);
      outside.on('data', (piece: Buffer) => {
        if (line.key === null) caller.read(piece);
        pay(piece);
      });
      inside.on('data', pay);
      inside.pipe(outside);
      outside.pipe(inside);
    });
    inside.setNoDelay(true);
    /** Each piece of a removed device is counted before it is passed on. */
    const pay = (piece: Buffer): void => {
      if (line.key === null || line.isListed || o.admission.moves(line.key, piece.length)) return;
      inside.destroy();
      outside.destroy();
    };
    const proof = new Proof();
    const listen = (piece: Buffer): void => {
      const word = proof.read(piece);
      if (word === null) return;
      inside.off('data', listen);
      // The pipe writes the refusal first.
      if (word === 'refused') setImmediate(() => outside.end());
      else if (caller.key === null) outside.destroy();
      else {
        line.key = caller.key;
        place(line);
      }
    };
    inside.on('data', listen);
    inside.on('error', () => outside.destroy());
    inside.on('close', () => outside.destroySoon());
    outside.on('close', () => {
      stay(line);
      count(line);
      lines.delete(line);
      inside.destroy();
    });
  });
  return listen(server, o.port);
}
