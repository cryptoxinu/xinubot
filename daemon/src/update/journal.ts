import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject, UpdateAdded } from '@xinu/proto';
import { flushFolder } from '../bots/git/objects.ts';
import { defineFaultPoints } from '../engine/fault.ts';
import { XinuError, diskError } from '../errors.ts';
import type { RulesFile } from '../policy/file-state.ts';
import type { AccountNote } from '../restore/journal.ts';
import type { TakenAway, TakenKind } from './taken.ts';
import type { Went } from './went.ts';

/** The steps of an update that a test may stop, each before and after it is on the disk. */
export const UPDATE_STEPS = [
  'ordered',
  'fetched',
  'verified',
  'backed_up',
  'paused',
  'copied',
  'asked',
  'tried',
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
 * `previous/snapshot/` has changed, and a start gives it up. From `installing` on Xinu Host has the word. In `trial` the
 * new build is whole and the bots work on it, for ten minutes, before it is good (R-542).
 */
export interface UpdateJournal {
  v: 1;
  step: 'preparing' | 'installing' | 'trial';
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
  /** The end of the night that it was signed for. Without it the owner wanted it at once. */
  until?: number;
  /** How often the new build was started. One that falls again and again has no more tries than that. */
  starts?: number;
  /** In `kept.json`: the way back costs data. Xinu Host reads it, and takes that way last (R-542). */
  newSchema?: boolean;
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
  /** What came since the copy, counted while the newer data could still be read. */
  added?: UpdateAdded;
  /** What was sent since. Without it, or with null, nobody can say. */
  went?: Went | null;
  /** What the owner took away since, which the copy still has. */
  taken?: TakenAway;
  unread?: TakenKind[];
  /** The files of `home/rules/` that the owner had changed, without an answer yet. */
  edits?: RulesFile[];
  /** Those of which such a change lies aside, as it was made on other rules than the older data has. */
  lies?: RulesFile[];
  /** The commits that the files of `home/` were made from. */
  shown?: string[];
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): boolean => typeof v === 'string' && v !== '';
const isCount = (v: unknown): boolean => Number.isSafeInteger(v) && Number(v) >= 0;
const isUpdate = (v: unknown): v is UpdateJournal =>
  isObject(v) &&
  v['v'] === 1 &&
  ['preparing', 'installing', 'trial'].some((s) => s === v['step']) &&
  [v['starts'], v['until']].every((n) => n === undefined || isCount(n)) &&
  (v['newSchema'] === undefined || typeof v['newSchema'] === 'boolean') &&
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

  /** The update that was good last, while its way back lies ready: by it the build before knows why it runs again. */
  kept(): UpdateJournal | null {
    return this.#read('kept', isUpdate);
  }
  keep(j: UpdateJournal | null): void {
    if (j !== null) this.#put('kept', j);
    else this.#drop('kept.json');
  }
  /** Before anything can fall over: this start of a build that is still being judged. False: there is nothing to judge. */
  countStart(version: string): boolean {
    return this.#count(version, (starts) => starts + 1);
  }
  /** It has ended as it was told to, so that start was no fall. */
  uncountStart(version: string): void {
    this.#count(version, (starts) => Math.max(0, starts - 1));
  }
  /** What fell before says nothing any more. */
  forgetStarts(version: string): void {
    if ((this.journal()?.starts ?? 0) > 0) this.#count(version, () => 0);
  }
  #count(version: string, next: (starts: number) => number): boolean {
    const j = this.journal();
    if (j === null || j.step === 'preparing' || j.to !== version) return false;
    this.write({ ...j, starts: next(j.starts ?? 0) });
    return true;
  }
  /** Something was purged that the copy of the data still has. */
  owesPurge(): boolean {
    return existsSync(join(this.folder, 'purge-owed.json'));
  }
  owePurge(): void {
    if (!this.owesPurge()) this.#put('purge-owed', { v: 1 });
  }

  /** The vault got a key that the copy of the data does not know. */
  hasNewKey(): boolean {
    return existsSync(join(this.folder, 'key-changed.json'));
  }
  noteNewKey(): void {
    if (!this.hasNewKey()) this.#put('key-changed', { v: 1 });
  }

  /** `but`: the image that stays when it is there. Whoever uses it looks at its digest first. */
  emptyStaging(but: string): void {
    if (!existsSync(this.image(but))) this.dropStaging();
    mkdirSync(this.staging, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(this.staging))
      if (name !== but) rmSync(join(this.staging, name), { recursive: true, force: true });
  }
  dropStaging(): void {
    rmSync(this.staging, { recursive: true, force: true });
  }
  /** The build that waited runs no more. */
  dropListener(): void {
    rmSync(this.listener, { recursive: true, force: true });
  }
  /**
   * An update that has ended leaves nothing here, and its journal goes last. A way back that was not taken leaves the
   * listener where it is, as that one goes on and asks again. One that is tried again tonight keeps its image.
   */
  done(which: 'journal' | 'back', how?: 'and goes on'): void {
    if (which === 'journal') this.dropListener();
    if (which === 'journal' && how === undefined) this.dropStaging();
    if (which === 'journal') for (const name of ['purge-owed.json', 'key-changed.json']) this.#drop(name);
    this.#drop(`${which}.json`);
  }
  #drop(name: string): void {
    if (!existsSync(join(this.folder, name))) return;
    rmSync(join(this.folder, name), { force: true });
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
