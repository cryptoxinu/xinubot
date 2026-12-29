import { type IncomingMessage, request } from 'node:http';
import { type Socket, connect } from 'node:net';
import { type TLSSocket, connect as connectSealed } from 'node:tls';
import type { Clock } from '../../ports.ts';
import { readAddress } from '../local/address.ts';
import { type Answer, LONGEST_TYPE, MOST_BYTES, MOST_MS, type Send, type Why } from './wire.ts';

export interface Sending {
  open: (q: Send, signal: AbortSignal, port: number) => Promise<Socket>;
  /** The one port of the device. No request can name another. */
  port: number;
  /** Asked anew each time: the network can be another one between two requests. */
  whyNot: (address: string, on: string) => Why | null;
  /** Whether a connection whose own end is at this address has left through this interface. */
  isFrom: (address: string, on: string) => boolean;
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
 * One request to the device over plain HTTP, or over TLS where it speaks that. The address is judged before the dial, and once more as the open connection
 * tells it, and that connection has to have left through the interface on which the device was heard: with a second way to
 * the same numbers, such as a VPN, another machine would answer there. Only then, and only while its time is not over, the
 * first byte goes out, and with it the key. Over TLS its certificate is looked at before that too. No name is looked up and no redirect is followed.
 */
export async function send(q: Send, o: Sending): Promise<Answer> {
  const late = new AbortController();
  let socket: Socket | null = null;
  let sealed: TLSSocket | null = null;
  const timer = o.clock.setTimer(q.ms ?? MOST_MS, () => {
    late.abort();
    socket?.destroy();
  });
  // Whoever asked has given up at that moment, and would be told of something else than what the device then does.
  const needTime = (): void => {
    if (late.signal.aborted || o.clock.now() >= q.by) throw new Error('its time is over');
  };
  try {
    needTime();
    const to = need(q, o, q.address);
    socket = await o.open(q, late.signal, o.port);
    if (socket.remotePort !== o.port) throw new Refused('not_home');
    if (need(q, o, socket.remoteAddress ?? '').host !== to.host) throw new Refused('not_home');
    if (!o.isFrom(socket.localAddress ?? '', q.interface)) throw new Refused('not_home');
    needTime();
    if (q.cert === undefined) return { id: q.id, ...(await answered(q, to, socket)) };
    sealed = connectSealed({ socket, servername: q.cert.name, rejectUnauthorized: false });
    const seal = await sealOf(sealed, q.cert, late.signal);
    needTime();
    return { id: q.id, ...(await answered(q, to, sealed)), seal };
  } catch (e) {
    return { id: q.id, failed: e instanceof Refused ? e.why : isParse(e) ? 'not_http' : 'no_answer' };
  } finally {
    timer.cancel();
    sealed?.destroy();
    socket?.destroy();
  }
}

interface To {
  host: string;
  /** As it stands in the header `Host`: without the zone, which means nothing to the device. */
  named: string;
}
function need(q: Send, o: Sending, address: string): To {
  const why = o.whyNot(address, q.interface);
  const read = readAddress(address);
  if (why !== null || read === null) throw new Refused(why ?? 'not_home');
  const zone = read.zone === null ? '' : `%${read.zone}`;
  const named = read.family === 4 ? read.address : `[${read.address}]`;
  return { host: `${read.address}${zone}`, named: `${named}:${o.port}` };
}

/** For the simulated house only. */
export const simulatedOpen: Sending['open'] = ({ address: host }, signal, port) =>
  new Promise((resolve, reject) => {
    const s = connect({ host, port, signal });
    // It stays, for an error after the end: nobody waits then, and it would end the program.
    s.on('error', reject);
    s.once('connect', () => resolve(s));
  });

/**
 * No authority stands behind the certificate of a device, so it is not asked for one: what counts is that the device is
 * the one of before. The first time only its name is known, and somebody who has pressed its button.
 */
const sealOf = (
  sealed: TLSSocket,
  { name, pin }: NonNullable<Send['cert']>,
  signal: AbortSignal,
): Promise<string> =>
  new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('its time is over')), { once: true });
    sealed.on('error', reject);
    // It may close the connection in the middle of the first words, which is no error of the socket.
    sealed.once('close', () => reject(new Error('it closed the connection')));
    sealed.once('secureConnect', () => {
      const its = sealed.getPeerX509Certificate();
      const seal = its?.fingerprint256.replaceAll(':', '').toLowerCase() ?? '';
      const named = /^CN=(.*)$/m.exec(its?.subject ?? '')?.[1]?.toLowerCase();
      if (named !== name.toLowerCase() || (pin !== null && pin !== seal)) reject(new Refused('stranger'));
      else resolve(seal);
    });
  });

function answered(q: Send, to: To, socket: Socket): Promise<Omit<Extract<Answer, { status: number }>, 'id'>> {
  const body = q.body === null ? null : Buffer.from(q.body, 'base64');
  const headers: Record<string, string> = Object.fromEntries(q.headers);
  headers['host'] = to.named;
  if (body !== null) headers['content-length'] = String(body.length);
  return new Promise((resolve, reject) => {
    // With a connection of its own the request has no agent, so nothing is kept open and nothing is tried again.
    const r = request({ method: q.method, path: q.path, headers, createConnection: () => socket });
    let hasCome = false;
    r.once('error', reject);
    // It would speak something else from now on.
    r.once('upgrade', () => reject(new Refused('not_http')));
    r.once('close', () => {
      if (!hasCome) reject(new Error('it closed the connection without an answer'));
    });
    r.once('response', (m) => {
      hasCome = true;
      read(m).then(resolve, reject);
    });
    r.end(body ?? undefined);
  });
}

async function read(m: IncomingMessage): Promise<{ status: number; type: string; body: string }> {
  const status = m.statusCode ?? 0;
  if (status >= 300 && status < 400) throw new Refused('redirect');
  if (status < 200 || status > 599) throw new Refused('not_http');
  // Nobody asked for a packed one.
  if ((m.headers['content-encoding'] ?? 'identity') !== 'identity') throw new Refused('not_http');
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of m as AsyncIterable<Buffer>) {
    bytes += part.length;
    if (bytes > MOST_BYTES) throw new Refused('too_large');
    parts.push(part);
  }
  return {
    status,
    type: (m.headers['content-type'] ?? '').slice(0, LONGEST_TYPE),
    body: Buffer.concat(parts).toString('base64'),
  };
}

const isParse = (e: unknown): boolean =>
  e instanceof Error && 'code' in e && typeof e.code === 'string' && e.code.startsWith('HPE_');
