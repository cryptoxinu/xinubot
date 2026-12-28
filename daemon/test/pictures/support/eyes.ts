import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ErrorCode, Json, JsonObject } from '@xinu/proto';
import type { RedactKind } from '../../../src/ports.ts';
import type { FixtureMap } from '../../support/fake-helper.ts';

/** What Xinu Host finds in a picture, or on a page. */
export interface Shown {
  text?: string;
  confidence?: number;
  coverage?: number;
  /** False: only the quick reader has answered. */
  careful?: boolean;
  takenAt?: string;
  error?: ErrorCode;
}
const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
/** The copy of a picture as the test knows it again in a request. */
export const copyOf = (blob: string, page = 0): Buffer =>
  Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from(`the copy of ${blob}, page ${page}`)]);
/** The same picture of a bot for the small places. */
export const smallCopyOf = (blob: string): Buffer =>
  Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from(`the small copy of ${blob}`)]);
export const copied = (blob: string, page = 0): string => copyOf(blob, page).toString('base64');

/**
 * The part of Xinu Host that draws and reads pictures, played: it knows the files that the test has made, and leaves each
 * copy where the real one does. The real one has tests of its own (`HelperMediaTests`).
 */
export class Eyes {
  /** The folder of the blobs, once there is one. */
  folder = '';
  /** Every call: `text a1b2c3 0`. */
  readonly calls: string[] = [];
  /** Runs before each answer. */
  before: (call: { method: string; blob: string; page: number }) => Promise<void> | void = () => undefined;
  readonly #known = new Map<string, Shown[]>();
  #n = 0;

  /** The bytes of a new picture, which are no real one. */
  picture(shows: Shown = {}, o: { orders?: string } = {}): { bytes: Buffer; blob: string } {
    const bytes = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      Buffer.from(`picture ${++this.#n} ${o.orders ?? ''}`),
    ]);
    this.knows(bytes, [shows]);
    return { bytes, blob: sha(bytes) };
  }
  /** What is found on the pages of a file; for a picture, on its only one. */
  knows(bytes: Uint8Array, pages: Shown[]): string {
    this.#known.set(sha(bytes), pages);
    return sha(bytes);
  }

  readonly fixtures: FixtureMap = {
    'media.text': (params) =>
      this.#answer(
        'text',
        params,
        ({ text = '', confidence = 95, coverage = 40, careful = true }, pages) => ({
          ...{ text, confidence, careful, coverage: text === '' ? 0 : coverage },
          ...(pages === null ? {} : { pages }),
        }),
      ),
    'media.convert': (params) => this.#copy('convert', params),
    'media.page': (params) => this.#copy('page', params),
  };

  async #answer(
    method: string,
    params: Json,
    make: (s: Shown, pages: number | null, at: { blob: string; page: number }) => JsonObject,
  ): Promise<Json> {
    const { blob, page = 0 } = params as { blob: string; page?: number };
    this.calls.push(`${method} ${blob.slice(0, 6)} ${page}`);
    await this.before({ method, blob, page });
    const pages = this.#known.get(blob);
    const shown = pages?.[Math.max(0, page - 1)];
    if (pages === undefined || shown === undefined) return { error: 'invalid_file' };
    return shown.error !== undefined
      ? { error: shown.error }
      : make(shown, page === 0 ? null : pages.length, { blob, page });
  }
  #copy(method: string, params: Json): Promise<Json> {
    return this.#answer(method, params, ({ takenAt }, pages, { blob, page }) => {
      const bytes = copyOf(blob, page);
      const isPhoto = (params as { photo?: boolean }).photo === true;
      const small = isPhoto ? smallCopyOf(blob) : null;
      for (const made of [bytes, ...(small === null ? [] : [small])])
        writeFileSync(join(this.folder, `.up-media-${sha(made)}`), made);
      return {
        ...{ blob: sha(bytes), size: bytes.length },
        ...(isPhoto ? { width: 828, height: 828 } : { width: 1568, height: 1176 }),
        ...(small === null ? {} : { small: { blob: sha(small), size: small.length } }),
        ...(takenAt === undefined ? {} : { takenAt }),
        ...(pages === null ? {} : { pages }),
      };
    });
  }
}
/** Forty words and more, as a page or a chat has them. */
export const page = (about: string): string =>
  `${about}\n${Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the page about it.`).join('\n')}`;

/** A picture that the real reader of the system has read, with what it gave. */
export interface RealReading {
  name: string;
  read: { text: string; confidence: number; coverage: number };
  hides: RedactKind;
  /** Parts of the secret in it. */
  secrets: string[];
}
export const REAL = (
  JSON.parse(readFileSync(join(import.meta.dirname, '../../fixtures/pictures/secrets.json'), 'utf8')) as {
    pictures: RealReading[];
  }
).pictures;
