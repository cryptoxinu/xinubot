import { randomUUID } from 'node:crypto';
import { type BigIntStats, lstatSync, mkdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { notCopied, removeTree } from './copy-tree.ts';

/** A file or folder by its number and that of its disk. */
export type Numbered = Pick<BigIntStats, 'ino' | 'dev'>;
export const lookAt = (path: string): BigIntStats | undefined =>
  lstatSync(path, { bigint: true, throwIfNoEntry: false });
export const isOne = (a: Numbered, b: Numbered): boolean => a.ino === b.ino && a.dev === b.dev;
/** Whether it is a name of this file. */
export function isNameOf(path: string, file: Numbered): boolean {
  const there = lookAt(path);
  return there !== undefined && isOne(there, file);
}

/** Where a copy goes until it is whole. */
export interface Beside {
  /** Nothing may be there. */
  folder: string;
  /** Hears what `dropNoted` needs after a kill: before there is anything of the copy, and once it is there. */
  notes?: (note: string) => void;
}
/** A name beside its place that nobody has. */
export const besideOf = (to: string, kind: 'copy' | 'back'): string =>
  join(dirname(to), `.${basename(to).slice(0, 60)}.${randomUUID()}.${kind}`);

/** The one name in such a folder. */
const NAME = 'copy';
const numberOf = ({ dev, ino }: Numbered): string => `${dev}/${ino}`;
const has = (path: string, number: string): boolean => {
  const there = lookAt(path);
  return there !== undefined && numberOf(there) === number;
};

/**
 * A copy on its way, in a folder that was made for it alone. A path does not say whose it is, for somebody else can have
 * come to stand there. So the folder is known by its number before there is anything in it, and the copy by its own once it
 * is there, and only what still has them is ever removed. While the copy has none, nothing in the folder is known to be ours.
 */
export class OwnCopy {
  readonly #folder: string;
  readonly #number: string;
  readonly #notes: (note: string) => void;
  /** That of the copy. Null: it was not whole yet. */
  #copy: string | null;

  private constructor(at: { folder: string; number: string; copy: string | null }, notes: Beside['notes']) {
    this.#folder = at.folder;
    this.#number = at.number;
    this.#copy = at.copy;
    this.#notes = notes ?? (() => undefined);
  }

  /** What is there already is not ours: then it throws, and touches nothing. */
  static make({ folder, notes }: Beside): OwnCopy {
    try {
      mkdirSync(folder, { mode: 0o700 });
    } catch (e) {
      if ((e as { code?: unknown }).code === 'EEXIST')
        throw new XinuError('conflict', `there is something at ${folder} already`);
      throw notCopied(e);
    }
    const number = numberOf(lstatSync(folder, { bigint: true }));
    const own = new OwnCopy({ folder, number, copy: null }, notes);
    try {
      own.#tell();
    } catch (e) {
      // Nobody would know it after a kill.
      if (has(folder, number)) rmdirSync(folder);
      throw e;
    }
    return own;
  }

  /** By what stands in a row. A row of an earlier build has a path alone, and that says nothing of whose it is. */
  static of(note: string): OwnCopy | null {
    if (!note.startsWith('{')) return null;
    const { folder, number, copy } = JSON.parse(note) as JsonObject;
    if (typeof folder !== 'string' || typeof number !== 'string') return null;
    return new OwnCopy({ folder, number, copy: typeof copy === 'string' ? copy : null }, undefined);
  }

  /** Where the copy stands. */
  get path(): string {
    return join(this.#folder, NAME);
  }
  #tell(): void {
    this.#notes(JSON.stringify({ folder: this.#folder, number: this.#number, copy: this.#copy }));
  }
  /** The copy is there. */
  noteCopy(): void {
    this.#copy = numberOf(lstatSync(this.path, { bigint: true }));
    this.#tell();
  }
  isStill(): boolean {
    return has(this.#folder, this.#number) && (this.#copy === null || has(this.path, this.#copy));
  }

  /**
   * Takes it away, and nothing that came to stand in its place or beside it. Twice does no harm. Of a copy without a number
   * only the empty folder goes: `copyTree` clears up its own half, and after a kill nobody can say whose it is.
   */
  async drop(): Promise<void> {
    const what = this.#copy !== null && this.isStill() ? lookAt(this.path) : undefined;
    // A second name of a file goes as a name, for its flags and rights are those of the file.
    if (what?.isFile() === true && what.nlink > 1n) unlinkSync(this.path);
    else if (what !== undefined) await removeTree(this.path, () => this.isStill());
    if (!has(this.#folder, this.#number)) return;
    try {
      rmdirSync(this.#folder);
    } catch (e) {
      // Something else is in it, which is not ours.
      const { code } = e as { code?: unknown };
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST') throw e;
    }
  }
}

/** Takes away what a kill has left of the copy that this note is about. */
export const dropNoted = async (note: string): Promise<void> => OwnCopy.of(note)?.drop();
