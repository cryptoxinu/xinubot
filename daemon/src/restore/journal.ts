import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { reasonOf } from '../backup/destination.ts';
import type { BackupManifest } from '../backup/manifest.ts';
import { isDigest } from '../backup/set.ts';
import type { Check } from '../backup/service.ts';
import { flushFolder } from '../bots/git/objects.ts';
import { defineFaultPoints } from '../engine/fault.ts';
import { XinuError, diskError } from '../errors.ts';
import { isSession } from './session.ts';
import type { RulesFile } from '../policy/file-state.ts';

/** The last step that is done and on the disk. `begun`: Xinu Host has written the journal, and nothing is done yet. */
export const STEPS = ['begun', 'fetched', 'verified', 'placed', 'committed', 'replayed', 'claimed'] as const;
export type Step = (typeof STEPS)[number];

FAULT: defineFaultPoints(
  'restore',
  [...STEPS.slice(1), 'done', 'file'].flatMap((s) => [`before_restore_${s}`, `after_restore_${s}`]),
);

/** What L33 notes of each account before a rollback, from the database that is left behind (rule 42). */
export interface AccountNote {
  id: string;
  state: 'ok' | 'needs_sign_in' | 'removing';
  paused: boolean;
  binding: number;
  generation: number;
  /** The number of the slot in force. */
  inForce?: number;
  suite?: string;
  localOnly?: true;
}

/** `restore/journal.json`. Xinu Host writes the first one, and reads it while the daemon is down (rule 23). */
export interface Journal {
  v: 1;
  kind: 'restore' | 'rollback';
  /** The name of the set; of a rollback, any text without a word of the owner's. */
  set: string;
  /** One above what Xinu Host has seen. */
  minEpoch: number;
  /** Names this restore. */
  startedAt: number;
  step: Step;
  /** Why the last start stopped, as a reason or a code. */
  error?: string;
  /** The version that made the set, when it is newer than this one. */
  newer?: string;
  /** Of a rollback. Null: the database could not be read. */
  accounts?: AccountNote[] | null;
  /** Of a rollback: files of `home/rules/` with an edit that waits for the owner. They come along. */
  edits?: RulesFile[];
  /** Of a rollback: the commits that the files of `home/` were made from, by which an edit is known. */
  shown?: string[];
  /** The owner's word, written by Xinu Host: go on without these files of `restore/staging/lost.json`, by name. */
  without?: string[];
  /**
   * The set lies checked in the folder of this session and not at the place of the backups (R-725). Written by Xinu Host,
   * as only a copy that a person brought back has one.
   */
  session?: string;
  /** Of such a one: the id by which the list of installations knows this one. The id in the copy is another. */
  former?: string;
}

/** A file that a restore cannot bring back. */
export interface LostFile {
  plain: string;
  /** Its name at the destination; null: of a snapshot, or it went bad in staging. */
  stored: string | null;
  /** The disk would not read it just now. It may well be whole. */
  unread?: true;
}

/** What the steps before the database is opened found, for the ones after it. No key and no text. */
export interface Found {
  v: 1;
  /** When the set was taken. */
  setAt: number;
  epoch: number;
  ledgerN: number;
  /** The purges that the set knows; null: of a snapshot, whose numbers are those of the ledger here. */
  purges: string[] | null;
  auditHead: BackupManifest['auditHead'];
  homeCommit: string;
  /** The public halves of the keys that signed for this data before. */
  keys: string[];
  /** The highest epoch that was claimed at the destination. */
  claimEpoch: number;
  ledgerCopy: 'ok' | 'missing';
  /** By name in `blobs/`. */
  blobs: string[];
  /** The set promises them, and they do not open. Not among `blobs`. */
  lost: LostFile[];
  /** By name, those that were damaged before the set was made, so that it says itself that it lacks them. */
  lostBefore: string[];
  /** Of these, the ones that the owner has let go: a restore names them and does not ask. */
  letGo: string[];
  /** Of `blobs`, those that were opened. `kept`: they were in staging, and go into place. */
  opened: string[];
  kept: boolean;
  /** The digest of the database as it goes into place. */
  database: string;
  /** On a resumed restore the verified ledger must survive its rename too. */
  ledgerDigest?: string | null;
  /** The unpacked files and history before a restore moves them. */
  homeDigest?: string;
  checks: Check[];
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;

/** The files of one restore. `root`: a data folder, or the copy of one that a test works in. */
export class RestoreFiles {
  readonly root: string;
  readonly staging: string;
  readonly #at: (name: string) => string;

  constructor(root: string) {
    this.root = root;
    this.staging = join(root, 'restore', 'staging');
    this.#at = (name) => join(root, 'restore', `${name}.json`);
  }

  journal(): Journal | null {
    const j = this.#read('journal');
    if (j === null) return null;
    const right =
      isObject(j) &&
      j['v'] === 1 &&
      (j['kind'] === 'restore' || j['kind'] === 'rollback') &&
      typeof j['set'] === 'string' &&
      isCount(j['minEpoch']) &&
      isCount(j['startedAt']) &&
      STEPS.some((s) => s === j['step']) &&
      (j['accounts'] === undefined || j['accounts'] === null || Array.isArray(j['accounts'])) &&
      [j['edits'], j['shown']].every((x) => x === undefined || Array.isArray(x)) &&
      (j['session'] === undefined || isSession(j['session'])) &&
      (j['former'] === undefined || typeof j['former'] === 'string') &&
      (j['without'] === undefined || (Array.isArray(j['without']) && j['without'].every(isDigest)));
    // It is never guessed at: what is half in place would be taken for a whole system.
    if (!right)
      throw new XinuError('tool_failed', 'the journal of the restore cannot be read', {
        reason: 'journal_damaged',
      });
    return j as unknown as Journal;
  }
  /** Goes on to the next step, once all that it stands on is on the disk. */
  moved(step: Step): void {
    const j = { ...this.#here(), step };
    delete j.error;
    this.write(j);
  }
  /** Null: the set is from this version or an older one. */
  madeBy(newer: string | null): void {
    const j = this.#here();
    delete j.newer;
    this.write(newer === null ? j : { ...j, newer });
  }
  failed(e: unknown, step?: Step): void {
    const j = this.#here();
    const error = reasonOf(e) ?? (e instanceof XinuError ? e.code : 'tool_failed');
    this.write({ ...j, error, step: step ?? j.step });
  }
  #here(): Journal {
    const j = this.journal();
    if (j === null) throw new XinuError('conflict', 'no restore is under way');
    return j;
  }
  write(j: Journal): void {
    this.#put('journal', j);
  }
  done(): void {
    this.emptyStaging();
    rmSync(this.#at('found'), { force: true });
    rmSync(this.#at('journal'), { force: true });
    flushFolder(dirname(this.staging));
  }

  found(): Found {
    const f = this.#read('found');
    if (!isObject(f) || f['v'] !== 1)
      throw new XinuError('tool_failed', 'what the restore had found cannot be read', {
        reason: 'journal_damaged',
      });
    return f as unknown as Found;
  }
  writeFound(f: Found): void {
    this.#put('found', f);
  }

  /** Null too when it is damaged: no start and no backup may fail because of it, and the database has it as well. */
  report<T>(): T | null {
    let r: unknown;
    try {
      r = this.#read('report');
    } catch {
      return null;
    }
    return isObject(r) && isCount(r['epoch']) && Array.isArray(r['checks']) ? (r as T) : null;
  }
  writeReport(r: object): void {
    this.#put('report', r);
  }

  /**
   * The first set of what a rollback has returned is still to be made. This is no part of its journal: on a Mac without a
   * place for backups there is never such a set, and nothing may wait for that.
   */
  owesSet(): boolean {
    return existsSync(this.#at('first-set'));
  }
  oweSet(owes: boolean): void {
    if (owes) return this.#put('first-set', { v: 1 });
    rmSync(this.#at('first-set'), { force: true });
    flushFolder(dirname(this.staging));
  }

  /** Every plain copy that is not in its place yet. */
  emptyStaging(): void {
    rmSync(this.staging, { recursive: true, force: true });
    mkdirSync(this.staging, { recursive: true, mode: 0o700 });
  }

  #read(name: string): unknown {
    if (!existsSync(this.#at(name))) return null;
    try {
      return JSON.parse(readFileSync(this.#at(name), 'utf8'));
    } catch (e) {
      if (e instanceof SyntaxError) return undefined;
      throw diskError(e);
    }
  }
  #put(name: string, v: object): void {
    const part = `${this.#at(name)}.part`;
    try {
      rmSync(part, { force: true });
      writeFileSync(part, JSON.stringify(v), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(part, this.#at(name));
      flushFolder(dirname(part));
    } catch (e) {
      throw diskError(e);
    }
  }
}

export const isPast = (j: Journal, step: Step): boolean => STEPS.indexOf(j.step) >= STEPS.indexOf(step);
