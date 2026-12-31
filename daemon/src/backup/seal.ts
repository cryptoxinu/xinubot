import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { Decrypter, Encrypter, identityToRecipient } from 'age-encryption';
import { XinuError, diskError } from '../errors.ts';
import type { KeyBundle } from './recovery-key.ts';

/**
 * Sealing: an age file for the one recipient of the key. The library streams, so a file of any size takes little memory.
 * age says that nobody without the key read a file, not who made it. So the small files that say what a set is end with
 * a MAC, and they hold the digests of all the others.
 */
export interface Written {
  /** Of the file as it lies there. */
  sha256: string;
  size: number;
}
/** `plain`: of what is inside. */
export interface SealedFile extends Written {
  plainSha256: string;
  plainSize: number;
}

const CHUNK = 256 * 1024;
const TAG = 64;
const LINE_END = 10;

const refused = (why: string, reason: string): never => {
  throw new XinuError('tool_failed', why, { reason });
};

/** The bytes of a file, then its digest and size as `told`. */
function counted(told: Written): TransformStream<Uint8Array, Uint8Array> {
  const hash = createHash('sha256');
  return new TransformStream({
    transform(chunk, out) {
      hash.update(chunk);
      told.size += chunk.byteLength;
      out.enqueue(chunk);
    },
    flush() {
      told.sha256 = hash.digest('hex');
    },
  });
}

export const reading = (file: FileHandle): ReadableStream<Uint8Array> => {
  let at = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(out) {
        const { bytesRead, buffer } = await file.read(new Uint8Array(CHUNK), 0, CHUNK, at);
        at += bytesRead;
        if (bytesRead === 0) out.close();
        else out.enqueue(buffer.subarray(0, bytesRead));
      },
    },
    { highWaterMark: 0 },
  );
};

/** Writes a new file that only the owner can read, and syncs it. */
async function writeAll(to: string, from: ReadableStream<Uint8Array>): Promise<void> {
  const file = await open(to, 'wx', 0o600);
  try {
    for await (const chunk of from) await file.writeFile(chunk);
    await file.sync();
  } finally {
    await file.close();
  }
}

const nothing = (): Written => ({ sha256: '', size: 0 });

/** Of a file as it lies there. */
export async function digestOf(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part as Buffer);
  return hash.digest('hex');
}

const sealStream = async (
  from: ReadableStream<Uint8Array>,
  to: string,
  key: KeyBundle,
): Promise<SealedFile> => sealFor(from, to, [await identityToRecipient(key.ageIdentity)]);

/** Seals a stream into a new file that each of these recipients alone can open. */
export async function sealFor(
  from: ReadableStream<Uint8Array>,
  to: string,
  recipients: readonly string[],
): Promise<SealedFile> {
  const plain = nothing();
  const sealed = nothing();
  const age = new Encrypter();
  for (const one of recipients) age.addRecipient(one);
  const out = await age.encrypt(from.pipeThrough(counted(plain)));
  await writeAll(to, out.pipeThrough(counted(sealed)));
  return { ...sealed, plainSha256: plain.sha256, plainSize: plain.size };
}

/** Seals a file into a new one. */
export async function sealFile(from: string, to: string, key: KeyBundle): Promise<SealedFile> {
  try {
    const file = await open(from, 'r');
    try {
      return await sealStream(reading(file), to, key);
    } finally {
      await file.close();
    }
  } catch (e) {
    throw diskError(e);
  }
}

export async function sealBytes(bytes: Uint8Array, to: string, key: KeyBundle): Promise<SealedFile> {
  try {
    return await sealStream(new Blob([new Uint8Array(bytes)]).stream(), to, key);
  } catch (e) {
    throw diskError(e);
  }
}

/** Every failure of the library is one answer: the file is not one of ours, or is not as it was written. */
async function opened(from: ReadableStream<Uint8Array>, key: KeyBundle): Promise<ReadableStream<Uint8Array>> {
  const age = new Decrypter();
  age.addIdentity(key.ageIdentity);
  return age.decrypt(from);
}

/** Opens a sealed file into a new one. */
export async function openFile(from: string, to: string, key: KeyBundle): Promise<SealedFile> {
  const plain = nothing();
  const sealed = nothing();
  const file = await open(from, 'r').catch((e: unknown) => Promise.reject(diskError(e) as Error));
  try {
    const inside = await opened(reading(file).pipeThrough(counted(sealed)), key);
    await writeAll(to, inside.pipeThrough(counted(plain)));
  } catch (e) {
    throw unopened(e);
  } finally {
    await file.close();
  }
  return { ...sealed, plainSha256: plain.sha256, plainSize: plain.size };
}

/** The same for a small one, in memory. `most`: it is refused when it holds more. */
export async function openBytes(from: string, key: KeyBundle, most: number): Promise<Uint8Array> {
  const file = await open(from, 'r').catch((e: unknown) => Promise.reject(diskError(e) as Error));
  try {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of await opened(reading(file), key)) {
      size += chunk.byteLength;
      if (size > most) refused('a file of the backup is larger than it can be', 'set_damaged');
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  } catch (e) {
    throw unopened(e);
  } finally {
    await file.close();
  }
}

function unopened(e: unknown): unknown {
  const known = diskError(e);
  if (known instanceof XinuError) return known;
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code.startsWith('E')) return e;
  return new XinuError('tool_failed', 'a file of the backup was changed, or belongs to another key', {
    reason: 'set_damaged',
  });
}

const tagOf = (key: KeyBundle, text: string | Uint8Array): string =>
  createHmac('sha256', Buffer.from(key.macKey, 'base64url')).update(text).digest('hex');

/** The text, a line end, and the HMAC-SHA-256 of both. */
export function withTag(text: string, key: KeyBundle): string {
  const before = `${text}\n`;
  return before + tagOf(key, before);
}

/** The text before the tag. One that anybody without `macKey` made is refused, also when it is sealed to our key. */
export function checkTag(bytes: Uint8Array, key: KeyBundle): string {
  const all = Buffer.from(bytes);
  const before = all.subarray(0, Math.max(0, all.length - TAG));
  const given = all.subarray(before.length);
  const wanted = Buffer.from(tagOf(key, before));
  if (before.at(-1) !== LINE_END || given.length !== wanted.length || !timingSafeEqual(given, wanted))
    refused('a file of the backup was not made by this key', 'set_forged');
  return before.toString('utf8', 0, before.length - 1);
}
