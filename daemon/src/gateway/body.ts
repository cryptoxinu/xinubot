import type { IncomingMessage } from 'node:http';
import { createHash } from 'node:crypto';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { MAX_BLOB_BYTES } from '../store/blobs.ts';

export const MAX_JSON = 1024 * 1024;
export const MAX_PAIRING = 4 * 1024;
export { MAX_BLOB_BYTES };

/** Thrown when the connection is cut because its body did not come in time. Nobody is there to read an answer. */
export class CutOff extends Error {}

export interface BodyLimits {
  maxBytes: number;
  /** The digest that the request was signed with. */
  digest?: string;
  /** Longest wait without a byte. */
  quietMs?: number;
  /** Longest wait for the whole. */
  wholeMs?: number;
}

/** The longest wait for the whole body of an ordinary request. A line of 16 KB a second has brought the largest by then. */
export const JSON_MS = 2 * 60_000;
/** The same for a file: ten minutes, and what such a line needs for its size. */
export const uploadMs = (size: number): number => 10 * 60_000 + size / 16;

const tooLarge = (maxBytes: number): never => {
  throw new XinuError('invalid_argument', 'the body is too large', { maxBytes });
};

/** Refuses a stated length above the limit before a byte is read. */
export function checkLength(req: IncomingMessage, maxBytes: number): void {
  const stated = req.headers['content-length'];
  if (stated !== undefined && Number(stated) > maxBytes) tooLarge(maxBytes);
  if (maxBytes === 0 && req.headers['transfer-encoding'] !== undefined) tooLarge(maxBytes);
}

/** The body as it comes in. It ends with an error unless it is whole, in time and the one that was signed. */
export async function* readBody(
  req: IncomingMessage,
  clock: Clock,
  o: BodyLimits,
): AsyncGenerator<Uint8Array> {
  checkLength(req, o.maxBytes);
  const hash = createHash('sha256');
  const cut = (): void => void req.destroy(new CutOff());
  const whole = o.wholeMs === undefined ? null : clock.setTimer(o.wholeMs, cut);
  const wait = (): { cancel(): void } | null =>
    o.quietMs === undefined ? null : clock.setTimer(o.quietMs, cut);
  let quiet = wait();
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      quiet?.cancel();
      size += chunk.length;
      if (size > o.maxBytes) tooLarge(o.maxBytes);
      hash.update(chunk);
      yield chunk;
      quiet = wait();
    }
  } finally {
    quiet?.cancel();
    whole?.cancel();
  }
  if (o.digest !== undefined && hash.digest('hex') !== o.digest) {
    throw new XinuError('bad_signature', 'the body is not the one that was signed');
  }
}

export async function wholeBody(req: IncomingMessage, clock: Clock, o: BodyLimits): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const part of readBody(req, clock, o)) parts.push(part);
  const whole = Buffer.concat(parts);
  for (const part of parts) part.fill(0);
  return whole;
}

export function readJson(bytes: Buffer): JsonObject {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as JsonObject;
  } catch {
    // Said below, without the text.
  } finally {
    // It may hold a value of the vault.
    bytes.fill(0);
  }
  throw new XinuError('invalid_argument', 'the body is not a JSON object');
}

/** The query as an object: each name once, whole numbers as numbers. */
export function readQuery(text: string, whole: readonly string[]): JsonObject {
  const out: JsonObject = {};
  for (const [name, value] of new URLSearchParams(text)) {
    if (Object.hasOwn(out, name)) throw new XinuError('invalid_argument', 'a query name stands twice');
    // What is no number stays a text, and the check of the route refuses it.
    out[name] = whole.includes(name) && /^\d{1,16}$/.test(value) ? Number(value) : value;
  }
  return out;
}
