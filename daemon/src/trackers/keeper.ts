import type { Reader } from '../engine/rows.ts';
import { switchedOff } from '../routes.ts';
import type { WholeTable } from '../documents/query/whole.ts';
import type { List } from './fill.ts';
import type { Collection, Values } from './types.ts';

/**
 * Whose write it is. `hand`: the owner changes a row on a device. `taken`: they take what was proposed. `said`: code has
 * read it out of their sentence. `photo`: out of a picture that they gave. `list`: code copies it out of a file.
 */
export type WrittenBy = 'hand' | 'taken' | 'said' | 'photo' | 'list' | 'run' | 'system';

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
  /** An earlier message of the same talk in which the owner said it. */
  order?: string;
}

/** A table out of a file of the owner, for a tracker that a part keeps. */
export interface KeptList {
  collection: Collection;
  table: WholeTable;
  /** Column to field, as the bot has said it. */
  columns: Readonly<Record<string, string>>;
  /** What the bot says of every line, because the file does not. */
  every: Values;
  /** The words of the owner in the messages that this run answers. */
  words: string;
  /** What the owner has chosen in this run on the card of a question. Null: it was not asked. */
  answered: (prompt: string) => string | null;
}
/** Thrown out of `list`: the file can be read in two ways, and only the owner knows which one is right. */
export class AskFirst extends Error {
  readonly prompt: string;
  readonly options: readonly string[];
  constructor(prompt: string, options: readonly string[]) {
    super('the owner has to be asked first');
    this.prompt = prompt;
    this.options = options;
  }
}
export interface ReadList extends List {
  /** Columns that went into no field. */
  unmapped: string[];
  /** Rows of other trackers of this part that the same file gives. `gone`: keys of rows that it does not have any more. */
  also: { collection: string; list: List; gone?: Values[] }[];
  /** What was read, in one sentence for the owner. */
  says: string;
}

/** What another part of the daemon knows of a tracker that ships with it: what may stand in its rows. */
export interface Keeper {
  /** The write as it is made. Throws `policy_blocked` for what may not be written. */
  row(r: Reader, w: KeptWrite): { key: Values; values: Values };
  /** Whether these values are older than those that stand. They then change nothing. */
  isOlder(now: Values, next: Values): boolean;
  /** What has to be said with a row, because it is old. */
  age(r: Reader, data: Values): string | null;
  /** How a bot shows the owner all of it. It is said with the rows that the bot reads. */
  readonly shows?: string;
  /** What has to be said with a row, because it may count something for the second time. */
  doubt(data: Values): string | null;
  /** The fields whose amounts make a sum over the rows. A price for one piece makes none. */
  adds(slug: string): readonly string[];
  /** The row for whoever adds up without asking `doubt`: what may be there twice has no amount, and says so. */
  counted(data: Values): Values;
  /** What the columns of an exported file can be called. */
  names(slug: string): string[];
  /** Which other tracker can lose rows when a file replaces the list, if any. */
  replaces(slug: string): string | null;
  /** The rows of such a file. Throws `invalid_argument` with the check that it fails: then nothing of it is written. */
  list(r: Reader, l: KeptList): ReadList;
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
