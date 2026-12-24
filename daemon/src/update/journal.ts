import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { flushFolder } from '../bots/git/objects.ts';
import { defineFaultPoints } from '../engine/fault.ts';
import { XinuError, diskError } from '../errors.ts';
import type { AccountNote } from '../restore/journal.ts';

/** The steps of an update that a test may stop, each before and after it is on the disk. */
export const UPDATE_STEPS = [
  'fetched',
  'verified',
  'paused',
  'backed_up',
  'copied',
  'asked',
  'settled',
] as const;
FAULT: defineFaultPoints(
  'update',
  [...UPDATE_STEPS, 'back_asked', 'back_agreed', 'back_returned'].flatMap((s) => [
    `before_update_${s}`,
    `after_update_${s}`,
  ]),
);

/**
 * `update/journal.json`: an update that is under way. While its step is `preparing` nothing outside `update/` and
 * `previous/snapshot/` has changed, and a start gives it up. From `installing` on Xinu Host has the word.
 */
export interface UpdateJournal {
  v: 1;
  step: 'preparing' | 'installing';
  startedAt: number;
  from: string;
  to: string;
  digest: string;
  /** How many the build before ships. None is ever taken away, so another count is another schema. */
  migrations: number;
  /** The parts that were off before: they are no fault of the new build. */
  off: string[];
  /** What macOS allowed before, by namespace. */
  allowed: string[];
}

/** `update/back.json`: the owner has signed the way back. */
export interface BackJournal {
  v: 1;
  /** `asked`: Xinu Host may not have agreed yet. `returned`: the data is on its way through `restore/`. */
  step: 'asked' | 'agreed' | 'returned';
  startedAt: number;
  from: string;
  to: string;
  /** Another build has to come to its place. That it runs is then the proof that Xinu Host agreed. */
  swaps: boolean;
  /** Set when the data goes back too: the time of the copy. */
  dataFrom?: number;
  /** One above what this installation has signed under. */
  minEpoch: number;
  accounts?: AccountNote[] | null;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): boolean => typeof v === 'string' && v !== '';
const isCount = (v: unknown): boolean => Number.isSafeInteger(v) && Number(v) >= 0;
const isUpdate = (v: unknown): v is UpdateJournal =>
  isObject(v) &&
  v['v'] === 1 &&
  (v['step'] === 'preparing' || v['step'] === 'installing') &&
  [v['from'], v['to'], v['digest']].every(isText) &&
  [v['startedAt'], v['migrations']].every(isCount) &&
  [v['off'], v['allowed']].every(Array.isArray);
const isBack = (v: unknown): v is BackJournal =>
  isObject(v) &&
  v['v'] === 1 &&
  ['asked', 'agreed', 'returned'].some((s) => s === v['step']) &&
  [v['from'], v['to']].every(isText) &&
  [v['startedAt'], v['minEpoch']].every(isCount) &&
  typeof v['swaps'] === 'boolean' &&
  (v['dataFrom'] === undefined || isCount(v['dataFrom']));

/** The files of an update in one data folder. */
export class UpdateFiles {
  readonly root: string;
  readonly folder: string;
  readonly staging: string;
  /** Where the listener works, which waits for the owner's word. */
  readonly listener: string;

  constructor(root: string) {
    this.root = root;
    this.folder = join(root, 'update');
    this.staging = join(this.folder, 'staging');
    this.listener = join(this.folder, 'listener');
  }

  /** The image of a release. Xinu Host finds it here by its digest. */
  image(digest: string): string {
    return join(this.staging, digest);
  }

  journal(): UpdateJournal | null {
    return this.#read('journal', isUpdate);
  }
  write(j: UpdateJournal): void {
    this.#put('journal', j);
  }
  back(): BackJournal | null {
    return this.#read('back', isBack);
  }
  writeBack(j: BackJournal): void {
    this.#put('back', j);
  }

  emptyStaging(): void {
    rmSync(this.staging, { recursive: true, force: true });
    mkdirSync(this.staging, { recursive: true, mode: 0o700 });
  }
  /**
   * An update that has ended leaves nothing here, and its journal goes last. A way back that was not taken leaves the
   * listener where it is, as that one goes on and asks again.
   */
  done(which: 'journal' | 'back'): void {
    if (which === 'journal')
      for (const path of [this.staging, this.listener]) rmSync(path, { recursive: true, force: true });
    if (!existsSync(this.folder)) return;
    rmSync(join(this.folder, `${which}.json`), { force: true });
    flushFolder(this.folder);
  }

  #read<T>(name: string, fits: (v: unknown) => v is T): T | null {
    const path = join(this.folder, `${name}.json`);
    if (!existsSync(path)) return null;
    let v: unknown;
    try {
      v = JSON.parse(readFileSync(path, 'utf8'));
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw diskError(e);
    }
    // It is written whole or not at all, so this is no trace of a crash, and nobody guesses what it meant.
    if (!fits(v))
      throw new XinuError('tool_failed', 'the journal of the update cannot be read', {
        reason: 'journal_damaged',
      });
    return v;
  }
  #put(name: string, v: object): void {
    const path = join(this.folder, `${name}.json`);
    try {
      mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      rmSync(`${path}.part`, { force: true });
      writeFileSync(`${path}.part`, JSON.stringify(v), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(`${path}.part`, path);
      flushFolder(this.folder);
    } catch (e) {
      throw diskError(e);
    }
  }
}
