import { type IncomingMessage, request } from 'node:http';
import { type Socket, connect } from 'node:net';
import type { Clock } from '../../ports.ts';
import { readAddress } from '../local/address.ts';
import { type Answer, MOST_BYTES, type Send, type Why } from './wire.ts';

/** From the dial to the last byte. */
const MOST_MS = 10_000;

export interface Sending {
  /** The one port of the device. No request can name another. */
  port: number;
  /** Asked anew each time: the network can be another one between two requests. */
  whyNot: (address: string, on: string) => Why | null;
  clock: Clock;
}

class Refused extends Error {
  readonly why: Why;
  constructor(why: Why) {
    super(why);
    this.why = why;
  }
}

/**
 * One request to the device over plain HTTP. The address is judged before the dial, and once more as the open connection
 * tells it: only then the first byte goes out, and with it the key. No name is looked up and no redirect is followed.
 */
export async function send(q: Send, o: Sending): Promise<Answer> {
  const late = new AbortController();
  const timer = o.clock.setTimer(MOST_MS, () => late.abort());
  let socket: Socket | null = null;
  try {
    const to = need(q, o, q.address);
    socket = await opened(to, late.signal);
    if (socket.remotePort !== o.port) throw new Refused('not_home');
    need(q, o, socket.remoteAddress ?? '');
    return { id: q.id, ...(await answered(q, to, socket)) };
  } catch (e) {
    return { id: q.id, failed: e instanceof Refused ? e.why : isParse(e) ? 'not_http' : 'no_answer' };
  } finally {
    timer.cancel();
    socket?.destroy();
  }
}

interface To {
  host: string;
  port: number;
  /** As it stands in the header `Host`: without the zone, which means nothing to the device. */
  named: string;
}
function need(q: Send, o: Sending, address: string): To {
  const why = o.whyNot(address, q.interface);
  const read = readAddress(address);
  if (why !== null || read === null) throw new Refused(why ?? 'not_home');
  const zone = read.zone === null ? '' : `%${read.zone}`;
  const named = read.family === 4 ? read.address : `[${read.address}]`;
  return { host: `${read.address}${zone}`, port: o.port, named: `${named}:${o.port}` };
}

const opened = ({ host, port }: To, signal: AbortSignal): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const s = connect({ host, port, signal });
    // It stays, for an error after the end: nobody waits then, and it would end the program.
    s.on('error', reject);
    s.once('connect', () => resolve(s));
  });

function answered(q: Send, to: To, socket: Socket): Promise<Omit<Extract<Answer, { status: number }>, 'id'>> {
  const body = q.body === null ? null : Buffer.from(q.body, 'base64');
  const headers: Record<string, string> = Object.fromEntries(q.headers);
  headers['host'] = to.named;
  if (body !== null) headers['content-length'] = String(body.length);
  return new Promise((resolve, reject) => {
    // With a connection of its own the request has no agent, so nothing is kept open and nothing is tried again.
    const r = request({ method: q.method, path: q.path, headers, createConnection: () => socket });
    r.once('error', reject);
    r.once('response', (m) => {
      read(m).then(resolve, reject);
    });
    r.end(body ?? undefined);
  });
}

async function read(m: IncomingMessage): Promise<{ status: number; type: string; body: string }> {
  const status = m.statusCode ?? 0;
  if (status >= 300 && status < 400) throw new Refused('redirect');
  // Nobody asked for a packed one.
  if ((m.headers['content-encoding'] ?? 'identity') !== 'identity') throw new Refused('not_http');
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of m as AsyncIterable<Buffer>) {
    bytes += part.length;
    if (bytes > MOST_BYTES) throw new Refused('too_large');
    parts.push(part);
  }
  return { status, type: m.headers['content-type'] ?? '', body: Buffer.concat(parts).toString('base64') };
}

const isParse = (e: unknown): boolean =>
  e instanceof Error && 'code' in e && typeof e.code === 'string' && e.code.startsWith('HPE_');
