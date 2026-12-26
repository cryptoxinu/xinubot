import type { Reader } from '../engine/rows.ts';
import { switchedOff } from '../routes.ts';
import type { Collection, Values } from './types.ts';

/**
 * Whose write it is. `hand`: the owner changes a row on a device. `taken`: they take what was proposed. `said`: code has
 * read it out of their sentence. `list`: code copies it out of a file.
 */
export type WrittenBy = 'hand' | 'taken' | 'said' | 'list' | 'run' | 'system';

export interface KeptWrite {
  collection: Collection;
  by: WrittenBy;
  /** Checked against their types. */
  key: Values;
  values: Values;
  /** The row that is meant, when the write names it by its id. */
  now: Values | null;
  runId?: string;
  said?: string;
}

/** What another part of the daemon knows of a tracker that ships with it: what may stand in its rows. */
export interface Keeper {
  /** The write as it is made. Throws `policy_blocked` for what may not be written. */
  row(r: Reader, w: KeptWrite): { key: Values; values: Values };
  /** Whether these values are older than those that stand. They then change nothing. */
  isOlder(now: Values, next: Values): boolean;
  /** What has to be said with a row, because it is old. */
  age(r: Reader, data: Values): string | null;
}

/** The parts that keep a tracker, by the name that its template has for them. */
export class Keepers {
  readonly #by = new Map<string, Keeper>();
  readonly #nameOf: (slug: string) => string | undefined;
  constructor(nameOf: (slug: string) => string | undefined) {
    this.#nameOf = nameOf;
  }
  add(name: string, keeper: Keeper): void {
    this.#by.set(name, keeper);
  }
  /** Null for a tracker that nobody keeps. While its keeper is off, nothing but a hand writes into one that has some. */
  of(slug: string, by: WrittenBy): Keeper | null {
    const name = this.#nameOf(slug);
    const keeper = this.ifThere(slug);
    if (name !== undefined && keeper === null && by !== 'hand' && by !== 'taken') throw switchedOff(name);
    return keeper;
  }
  /** For whoever only reads. */
  ifThere(slug: string): Keeper | null {
    const name = this.#nameOf(slug);
    return name === undefined ? null : (this.#by.get(name) ?? null);
  }
}
