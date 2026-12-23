import { createHash } from 'node:crypto';

/** The texts that the two ends sign on the wire, each a list of lines (L02, "Interfaces"). */
const lines = (...parts: (string | number)[]): string => parts.join('\n');

/** The headers of a signed request, in lower case as `node:http` gives them, and the one of a signed answer. */
export const HEADERS = {
  device: 'x-xinu-device',
  time: 'x-xinu-time',
  nonce: 'x-xinu-nonce',
  body: 'x-xinu-body',
  epoch: 'x-xinu-epoch',
  signature: 'x-xinu-sig',
  daemonSignature: 'x-xinu-daemon-sig',
} as const;

/** Every route lies under this path, which is part of what is signed. */
export const BASE = '/v1';

export interface SignedRequest {
  method: string;
  /** With its query, exactly as sent. */
  path: string;
  /** Hex of the SHA-256 of the body, or of the empty string. */
  body: string;
  time: number | string;
  nonce: string;
  deviceId: string;
  /** Empty when the request carries none. */
  epoch: number | string;
}

export const requestText = (r: SignedRequest): string =>
  lines('XINU1', r.method, r.path, r.body, r.time, r.nonce, r.deviceId, r.epoch);

/** `body` is the hex digest of the answer; for a blob that is its name. */
export const answerText = (r: { nonce: string; status: number; body: string }): string =>
  lines('XINU1R', r.nonce, r.status, r.body);

export const helloText = (nonce: string): string => lines('XINU1HELLO', nonce);

export const streamText = (s: { challenge: string; epoch: number; after: number }): string =>
  lines('XINU1WS', s.challenge, s.epoch, s.after);

/** The six digits that both screens show at a pairing. */
export function sixDigits(daemonPub: string, signPub: string): string {
  const hash = createHash('sha256')
    .update(Buffer.from(daemonPub, 'base64url'))
    .update(Buffer.from(signPub, 'base64url'))
    .digest();
  return String(hash.readBigUInt64BE(0) % 1_000_000n).padStart(6, '0');
}
