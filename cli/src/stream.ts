import { setTimeout as wait } from 'node:timers/promises';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex, verifySignature } from '@xinu/proto/signing';
import { BASE, HEADERS, PROTOCOL, answerText, streamText } from '@xinu/proto/wire';
import { WebSocket } from 'ws';
import { type Client, signedHeaders } from './client.ts';
import { failed, isUnreachable } from './failure.ts';

const DELAYS_MS = [500, 1000, 2000, 4000, 8000, 15_000];
const QUIET_MS = 45_000;
const CLOSE_MS = 1000;
const REVOKED = 4401;
const NEEDS_SNAPSHOT = 4409;
const TOO_OLD = 4426;

/** Where a client has got to. */
export interface Cursor {
  seq: number;
  epoch: number;
}

export interface Follower {
  frame(f: JsonObject): void;
  /** The connection came or went. */
  link(open: boolean): void;
  /** The gap was too long to be sent. The cursor is at the present now. */
  jumped(): void;
}

/** Waits for the work, or for the signal, whichever comes first. */
async function unless(signal: AbortSignal, work: Promise<unknown>): Promise<void> {
  if (signal.aborted) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const end = (): void => resolve();
  signal.addEventListener('abort', end, { once: true });
  try {
    await Promise.race([work, promise]);
  } finally {
    signal.removeEventListener('abort', end);
  }
}

/** Frames from the cursor on, over as many connections as it takes, until `signal` ends it (rule 20). */
export async function follow(client: Client, at: Cursor, to: Follower, signal: AbortSignal): Promise<void> {
  for (let tries = 0; !signal.aborted; tries++) {
    try {
      // Proves the daemon, and says why if this device may not read any more.
      await unless(signal, client.get('/state?after=2147483647'));
      if (signal.aborted) return;
      const code = await once(client, at, signal, {
        ...to,
        link(open) {
          if (open) tries = 0;
          to.link(open);
        },
      });
      // The next request says why.
      if (code === REVOKED || code === TOO_OLD) continue;
      if (code === NEEDS_SNAPSHOT) {
        const now = present(client);
        await unless(signal, now);
        if (signal.aborted) return;
        Object.assign(at, await now);
        to.jumped();
        continue;
      }
    } catch (e) {
      if (!isUnreachable(e)) throw e;
    }
    const delay = DELAYS_MS[Math.min(tries, DELAYS_MS.length - 1)] ?? 0;
    await wait(delay * (0.75 + Math.random() / 2), undefined, { signal }).catch(() => undefined);
  }
}

/** The place where a client without a history begins. It throws when the daemon has another past than this program. */
export async function present(client: Client): Promise<Cursor> {
  // The first part of it has the numbers.
  const { seq, epoch } = await client.get<Cursor & JsonObject>('/snapshot');
  client.epochIs(epoch);
  return { seq, epoch };
}

/** One connection. Resolves with the code it was closed with. */
function once(client: Client, at: Cursor, signal: AbortSignal, to: Follower): Promise<number> {
  const { pairing, connection } = client;
  const path = `${BASE}/stream`;
  const headers = signedHeaders({ ...pairing, epoch: '' }, 'GET', path);
  const url = new URL(path, connection.url);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url, {
    ...{ headers, perMessageDeflate: false, handshakeTimeout: 10_000 },
    ...connection.dial(),
  });
  return new Promise((resolve, reject) => {
    let open = false;
    let quiet: NodeJS.Timeout | undefined;
    const heard = (): void => {
      clearTimeout(quiet);
      quiet = setTimeout(() => ws.terminate(), QUIET_MS);
    };
    let last: NodeJS.Timeout | undefined;
    // A daemon that does not answer the close must not keep the program.
    const end = (): void => {
      ws.close(1000);
      last = setTimeout(() => ws.terminate(), CLOSE_MS);
    };
    signal.addEventListener('abort', end, { once: true });
    ws.on('upgrade', (res) => {
      const text = answerText({ nonce: headers[HEADERS.nonce] ?? '', status: 101, body: sha256Hex('') });
      const signature = String(res.headers[HEADERS.daemonSignature] ?? '');
      if (verifySignature(text, signature, pairing.daemonPub)) return;
      reject(failed('what answers there is not your Xinu Bot: its signature is wrong'));
      ws.terminate();
    });
    ws.on('ping', heard);
    ws.on('message', (data) => {
      heard();
      const f = JSON.parse((data as Buffer).toString()) as JsonObject;
      if (typeof f['challenge'] === 'string') {
        const { seq: after, epoch } = at;
        const hello = { epoch, after, protocol: PROTOCOL };
        const signature = pairing.key.sign(streamText({ challenge: f['challenge'], ...hello }));
        ws.send(JSON.stringify({ ...hello, signature }));
        open = true;
        to.link(true);
        return;
      }
      if (typeof f['seq'] === 'number') {
        if (f['seq'] <= at.seq) return;
        at.seq = f['seq'];
      }
      if (typeof f['type'] === 'string') to.frame(f);
    });
    // The close that follows says enough.
    ws.on('error', () => undefined);
    ws.on('close', (code) => {
      clearTimeout(quiet);
      clearTimeout(last);
      signal.removeEventListener('abort', end);
      if (open) to.link(false);
      resolve(code);
    });
    heard();
  });
}
