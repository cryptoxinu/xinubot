import { createHash } from 'node:crypto';
import type { ProtocolRange } from '../gen/ts/index.ts';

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
  /** As many letters x as the caller wants back, to see that a way carries full packets in both directions. */
  fill: 'x-xinu-fill',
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

/**
 * The versions of the protocol that this code speaks (R-334). `max` goes up by one with a release that adds to what an app
 * sends, and `min` only with a row in `proto/breaks.json` (R-566). `pnpm codegen` writes both for Swift.
 */
export const PROTOCOL: Readonly<ProtocolRange> = { min: 1, max: 1 };

export type TooOld = 'client_too_old' | 'daemon_too_old';

/** Which side has to be updated, and to which version. Null when the two share one. */
export function tooOld(client: ProtocolRange, daemon: ProtocolRange): { code: TooOld; reach: number } | null {
  if (client.max < daemon.min) return { code: 'client_too_old', reach: daemon.min };
  if (client.min > daemon.max) return { code: 'daemon_too_old', reach: client.min };
  return null;
}

/** What the daemon signs at a greeting: its own range, and its word on the client's. The last line can be empty. */
export const helloText = (h: { nonce: string; protocol: ProtocolRange; refused?: TooOld }): string =>
  lines('XINU1HELLO', h.nonce, h.protocol.min, h.protocol.max, h.refused ?? '');

/** `protocol` is the range of the client, which signs this. */
export const streamText = (s: {
  challenge: string;
  epoch: number;
  after: number;
  protocol: ProtocolRange;
}): string => lines('XINU1WS', s.challenge, s.epoch, s.after, s.protocol.min, s.protocol.max);

/** The six digits that both screens show at a pairing. */
export function sixDigits(daemonPub: string, signPub: string): string {
  const hash = createHash('sha256')
    .update(Buffer.from(daemonPub, 'base64url'))
    .update(Buffer.from(signPub, 'base64url'))
    .digest();
  return String(hash.readBigUInt64BE(0) % 1_000_000n).padStart(6, '0');
}
