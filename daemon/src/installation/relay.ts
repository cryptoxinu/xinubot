import { mkdirSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { CarriedRequest, RelayAnswer } from '@xinu/proto';
import type { Backups } from '../backup/jobs.ts';
import { metaOf, putMeta } from '../backup/claim.ts';
import { isStoredName, readSetName } from '../backup/set.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';

const KEY = 'carried_at';
/** A device fetches the files one after the other, and goes on with the list that it began with. */
const LIST_MS = 60 * 60_000;

/** The last whole copy that a device of the person holds. */
export interface Carried {
  set: string;
  at: number;
}
export function carriedIn(r: Reader): Carried | null {
  const text = metaOf(r, KEY);
  return text === null ? null : (JSON.parse(text) as Carried);
}
const noteCarried = (t: Tx, set: string, now: number): void =>
  putMeta(t, KEY, JSON.stringify({ set, at: now } satisfies Carried), now);

/** One sealed file on its way to a device. `end` takes it away. */
export interface RelayedFile {
  path: string;
  size: number;
  sha256: string;
  end(): void;
}

/**
 * The person's own copy (R-252): the sealed files of the newest whole set go from the place of the backups to a device of
 * theirs, one at a time and never opened, so that at most one lies on the volume of the installation.
 */
export class Relay {
  readonly #backups: () => Backups;
  readonly #clock: Clock;
  readonly #folder: string;
  #listed: { answer: RelayAnswer; at: number } | null = null;

  constructor(o: { backups: () => Backups; clock: Clock; root: string }) {
    this.#backups = o.backups;
    this.#clock = o.clock;
    this.#folder = join(o.root, 'tmp', 'relay');
  }

  /** What a process that ended has left. */
  clear(): void {
    rmSync(this.#folder, { recursive: true, force: true });
  }

  async list(): Promise<RelayAnswer> {
    const found = await this.#backups().carries();
    const answer = found ?? { files: [] };
    this.#listed = { answer, at: this.#clock.elapsed() };
    return answer;
  }

  /** `name`: as in the address, with `:` for each `/`. */
  async file(name: string): Promise<RelayedFile> {
    const stored = name.replaceAll(':', '/');
    const listed = await this.#list();
    const known = listed.files.find((f) => f.name === stored);
    if (known === undefined || !isStoredName(stored)) throw none();
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    const path = join(this.#folder, randomUUID());
    const end = (): void => rmSync(path, { force: true });
    try {
      const got = await this.#backups().carry(stored, path);
      if (got === null) throw none();
      // The ledger and the claim change between two backups. What the device was told no longer holds, so it asks anew.
      if (got.sha256 !== known.sha256 || got.size !== known.size) {
        this.#listed = null;
        throw new XinuError('conflict', 'the backup has changed. Ask for its list again', {
          reason: 'relay_changed',
        });
      }
      return { path, size: got.size, sha256: got.sha256, end };
    } catch (e) {
      end();
      throw e;
    }
  }

  async #list(): Promise<RelayAnswer> {
    const listed = this.#listed;
    if (listed !== null && this.#clock.elapsed() - listed.at < LIST_MS) return listed.answer;
    return this.list();
  }

  /** A device says that it holds all of a set and has checked each file and the seal. */
  accept(t: Tx, { set, files, checked }: CarriedRequest): void {
    if (!checked) throw new XinuError('invalid_argument', 'a copy that was not checked is none');
    const listed = this.#listed?.answer;
    if (readSetName(set) === null || listed?.set !== set || listed.files.length !== files)
      throw new XinuError('conflict', 'that is not the backup that was handed out last', {
        reason: 'relay_changed',
      });
    noteCarried(t, set, this.#clock.now());
  }
}
const none = (): XinuError => new XinuError('not_found', 'the backup has no such file');
