import { randomBytes } from 'node:crypto';
import { meta } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { SecretCarrier } from '../gateway/ports.ts';
import type { SecretSource } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { appKeyOf, canonicalAddress, digestOfWords, formDigestOf } from './app-key.ts';
import { keyOfPages } from './earlier.ts';
import { errandsWhere } from './store.ts';

/** Its name among the secrets of this Mac (contracts, section 8). */
export const KEY_NAME = 'errands.key';
/** Which key the digests in the store were made with. Of the key itself it says nothing. */
const MARK = 'errands_key_id';
const BYTES = 32;
const isKey = (text: string): boolean =>
  /^[\w-]+$/.test(text) && Buffer.from(text, 'base64url').length === BYTES;

interface KeyParts {
  secrets: () => Pick<SecretSource & SecretCarrier, 'get' | 'put'>;
  store: () => Store;
  clock: Pick<Clock, 'now'>;
}
/**
 * The key of every digest that a form leaves behind. It lies with the secrets of this Mac and never in the store, so that a
 * copy of the store, or a backup of it, is no place to try addresses and words against. Without it no form is begun, and
 * nothing takes its place.
 */
export class FormsKey {
  readonly #p: KeyParts;
  #key: string | null = null;
  #loading: Promise<void> | null = null;

  constructor(p: KeyParts) {
    this.#p = p;
  }
  get isThere(): boolean {
    return this.#key !== null;
  }
  /** For work that cannot wait: whoever begins it has loaded the key before. */
  now(): string {
    if (this.#key === null)
      throw new XinuError('conflict', 'the key of the forms is not read yet: try again in a moment', {
        applied: false,
      });
    return this.#key;
  }
  /** Reads it, and makes it when there has never been one. Two that ask at once get the same one. */
  load(): Promise<void> {
    if (this.#key !== null) return Promise.resolve();
    this.#loading ??= this.#load().finally(() => (this.#loading = null));
    return this.#loading;
  }
  async #load(): Promise<void> {
    let key: string;
    try {
      key = (await this.#read()) ?? (await this.#make());
      if (!isKey(key)) throw new XinuError('tool_failed', 'what lies there is no key');
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      const why = 'the key of the forms cannot be read on this Mac, so no form is begun';
      throw new XinuError(e.code, `${why}: ${e.message}`, { applied: false });
    }
    this.#p.store().tx((t) => {
      marks(t, key, this.#p.clock.now());
    });
    this.#key = key;
  }
  /** Null: there is none. Whatever else is in the way is no reason to make another one. */
  async #read(): Promise<string | null> {
    try {
      return await this.#p.secrets().get(KEY_NAME);
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  }
  async #make(): Promise<string> {
    const { get, put } = this.#p.secrets();
    await put(KEY_NAME, randomBytes(BYTES).toString('base64url'));
    // What is used is what is kept.
    return get(KEY_NAME);
  }
}

/**
 * Notes by which key the digests are made. On another Mac, or after a loss, it is another one, and then the digests of every
 * form whose address is still known are made anew, so that a second sending is noticed there too. Of one that was purged
 * nothing is left to make them from.
 */
function marks(t: Tx, key: string, now: number): void {
  const mark = digestOfWords(key, MARK);
  if (meta(t, MARK) === mark) return;
  const put = t.prepare('UPDATE errands SET form_digest = ?, app_key = ? WHERE id = ?');
  for (const e of errandsWhere(t, "address <> ''")) {
    const canonical = canonicalAddress(e.address);
    if (canonical === null) continue;
    const formDigest = formDigestOf(key, canonical);
    const { space } = e;
    put.run([formDigest, keyOfPages(key, space, e.plan.pages) ?? appKeyOf(key, { space, formDigest }), e.id]);
  }
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run([MARK, mark, now]);
}
