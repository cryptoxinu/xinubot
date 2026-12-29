import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { XinuError } from '../errors.ts';
import { type Destination, type Stored, reasonOf, trouble } from './destination.ts';
import { FORMAT, readFormat } from './manifest.ts';
import type { KeyBundle } from './recovery-key.ts';
import type { SealedFile } from './seal.ts';
import type { WorkArgs, WorkName, WorkResult } from './work.ts';

/** Who does the work of `Work`: a thread, or a test in its own. */
export interface Worker {
  do<N extends WorkName>(name: N, args: WorkArgs<N>): Promise<WorkResult<N>>;
}

/** The most that a manifest, the ledger or a mark holds. A larger one is not ours. */
const MOST_TEXT = 256 * 1024 * 1024;

/** The folders of a run. All of `backup/` holds nothing outside a run. */
export const FOLDERS = ['staging', 'outbox', 'inbox'] as const;
export function emptyFolders(backup: string): void {
  removeFolders(backup);
  for (const name of FOLDERS) mkdirSync(join(backup, name), { recursive: true, mode: 0o700 });
}
/** Of what was ended. What the disk or Xinu Host still brings finds no folder to put it in. */
export function removeFolders(backup: string): void {
  for (const name of FOLDERS) rmSync(join(backup, name), { recursive: true, force: true });
}

/** A destination together with the key: what goes there is sealed first, and what comes back is opened and checked. */
export class SealedPlace {
  readonly #to: Destination;
  readonly #worker: Worker;
  readonly #key: KeyBundle;
  readonly #backup: string;
  readonly #signal: AbortSignal | undefined;

  /** `backup`: a folder with an outbox and an inbox. No file is begun there after `signal`. */
  constructor(o: { to: Destination; worker: Worker; key: KeyBundle; backup: string; signal?: AbortSignal }) {
    this.#to = o.to;
    this.#worker = o.worker;
    this.#key = o.key;
    this.#backup = o.backup;
    this.#signal = o.signal;
  }

  get to(): Destination {
    return this.#to;
  }

  #in(folder: 'outbox' | 'inbox', name: string): string {
    if (this.#signal?.aborted === true) throw trouble('stopped');
    const path = join(this.#backup, folder, name);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    rmSync(path, { force: true });
    return path;
  }
  outbox(name: string): string {
    return this.#in('outbox', name);
  }

  /** Another key belongs to another folder. A new folder gets our mark. */
  async checkFormat(o: { write: boolean }): Promise<'ours' | 'new'> {
    const text = await this.#plain('format.json');
    if (text !== null) {
      if (readFormat(text).fingerprint !== this.#key.fingerprint) throw trouble('other_key');
      return 'ours';
    }
    if (o.write) {
      const path = this.outbox('format.json');
      writeFileSync(path, `${JSON.stringify({ v: FORMAT, fingerprint: this.#key.fingerprint })}\n`, {
        mode: 0o600,
      });
      await this.#sent('format.json', path);
    }
    return 'new';
  }
  async #plain(name: string): Promise<string | null> {
    const path = await this.#fetched(name);
    if (path === null) return null;
    const text = readFileSync(path, 'utf8');
    rmSync(path, { force: true });
    return text;
  }

  /** Puts a sealed file of the outbox at the destination, checks it there, and takes it out of the outbox. */
  async put(name: string, sealed: Stored, path = join(this.#backup, 'outbox', name)): Promise<void> {
    const lies = await this.#sent(name, path);
    if (lies.sha256 !== sealed.sha256 || lies.size !== sealed.size) throw trouble('not_as_written');
  }
  async #sent(name: string, path: string): Promise<Stored> {
    try {
      return await this.#to.put(name, path);
    } finally {
      rmSync(path, { force: true });
    }
  }

  async putText(name: string, text: string): Promise<void> {
    const path = this.outbox(name);
    await this.put(name, await this.#worker.do('sealText', { text, to: path, key: this.#key }), path);
  }

  /** Null when there is no such file. Anything else that is wrong with it throws. */
  async getText(name: string): Promise<string | null> {
    const path = await this.#fetched(name);
    if (path === null) return null;
    try {
      return await this.#worker.do('openText', { from: path, key: this.#key, most: MOST_TEXT });
    } finally {
      rmSync(path, { force: true });
    }
  }

  /** Fetches and opens a file. */
  async getFile(name: string, to: string): Promise<SealedFile> {
    const path = await this.#fetched(name);
    if (path === null)
      throw new XinuError('not_found', 'the backup has no such file', { reason: 'file_missing' });
    try {
      return await this.#worker.do('open', { from: path, to, key: this.#key });
    } finally {
      rmSync(path, { force: true });
    }
  }

  /** Fetches the sealed file as it lies there, for who takes it along. Null when there is no such file. */
  async raw(name: string, to: string): Promise<Stored | null> {
    const path = this.#in('inbox', name);
    try {
      const got = await this.#to.get(name, path);
      renameSync(path, to);
      return got;
    } catch (e) {
      rmSync(path, { force: true });
      if (this.#signal?.aborted === true) throw trouble('stopped');
      if (e instanceof XinuError && e.code === 'not_found' && reasonOf(e) === undefined) return null;
      throw e;
    }
  }

  async #fetched(name: string): Promise<string | null> {
    const path = this.#in('inbox', name);
    try {
      await this.#to.get(name, path);
      return path;
    } catch (e) {
      rmSync(path, { force: true });
      // A late "not found" must not start a search through the sets for a missing claim.
      if (this.#signal?.aborted === true) throw trouble('stopped');
      if (e instanceof XinuError && e.code === 'not_found' && reasonOf(e) === undefined) return null;
      throw e;
    }
  }
}
