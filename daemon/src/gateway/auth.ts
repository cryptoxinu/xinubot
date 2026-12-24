import type { IncomingMessage } from 'node:http';
import { verifySignature } from '@xinu/proto/signing';
import { HEADERS, requestText } from '@xinu/proto/wire';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { type Nonces, isNonce } from './nonces.ts';

const WINDOW_MS = 60_000;
/** Without a zero in front, so that one time has one text to sign. */
const NUMBER = /^(0|[1-9]\d{0,15})$/;

export interface Claims {
  device: string;
  time: number;
  nonce: string;
  body: string;
  epoch: string;
}

const one = (req: IncomingMessage, name: string): string => {
  const v = req.headers[name];
  return typeof v === 'string' ? v : '';
};

const no = (message: string, details?: { now: number }): never => {
  throw new XinuError('unauthenticated', message, details);
};

/** The headers of a signed request, checked for their form alone. */
export function readClaims(req: IncomingMessage): Claims {
  const [device, time, nonce, body, epoch] = [
    ...[HEADERS.device, HEADERS.time, HEADERS.nonce, HEADERS.body, HEADERS.epoch].map((n) => one(req, n)),
  ] as [string, string, string, string, string];
  if (device === '' || !NUMBER.test(time) || !isNonce(nonce) || !/^[0-9a-f]{64}$/.test(body)) {
    return no('the request is not signed');
  }
  if (epoch !== '' && !NUMBER.test(epoch)) return no('the request is not signed');
  return { device, time: Number(time), nonce, body, epoch };
}

/** Time, then signature, then nonce (rules 2 and 3). `pub` belongs to the device or key that the request names. */
export function checkSignature(
  req: IncomingMessage,
  c: Claims,
  o: { pub: string; clock: Clock; startedAt: number; nonces: Nonces },
): void {
  const now = o.clock.now();
  if (Math.abs(now - c.time) > WINDOW_MS || c.time < o.startedAt) {
    no('the clocks differ, or the request is old', { now });
  }
  const text = requestText({
    ...{ method: req.method ?? '', path: req.url ?? '', body: c.body, time: c.time },
    ...{ nonce: c.nonce, deviceId: c.device, epoch: c.epoch },
  });
  if (!verifySignature(text, one(req, HEADERS.signature), o.pub)) {
    throw new XinuError('bad_signature', 'the signature does not fit the request');
  }
  if (!o.nonces.take(c.device, c.nonce)) no('the nonce was used before', { now });
}
