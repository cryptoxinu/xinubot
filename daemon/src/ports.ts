import type { DeviceKind, Json, JsonObject, MessageBlock, OwnerBody, Proof } from '@xinu/proto';
import type { RefStart } from './memory/purge/starts.ts';
import type { KeptWords } from './redact/kept.ts';
import type { Held, Whose } from './redact/withheld.ts';
import type { Tx } from './store/index.ts';

export interface Clock {
  /** The time of day in milliseconds. It can be set, also backwards. */
  now(): number;
  /** Milliseconds since a moment of this process. For how long something takes: it only goes forward. */
  elapsed(): number;
  setTimer(ms: number, fn: () => void): { cancel(): void };
}

export type RedactPlace = 'store' | 'provider' | 'log';
export type RedactKind = 'private_key' | 'api_key' | 'token' | 'password' | 'card_number' | 'one_time_code';
export interface RedactHit {
  kind: RedactKind;
  count: number;
}
/** Where text changed: `start` and `end` in the old text, `length` of what stands there now. */
export interface RedactEdit {
  start: number;
  end: number;
  length: number;
  /** It has an item in the vault already, and the stand-in of that stands there now. */
  vault?: true;
}
export interface Redactor {
  /**
   * `whose`: the conversation that the words are of, for what is withheld there. It has no default, so that nobody leaves
   * it out unseen: text of no conversation says `{ thread: null }`.
   */
  redact(
    text: string,
    place: RedactPlace,
    whose: Whose,
  ): { text: string; hits: RedactHit[]; edits: RedactEdit[] };
  redactJson(v: Json, place: RedactPlace, whose: Whose): { value: Json; hits: RedactHit[] };
  /**
   * For a text that is still being written: whether it stops inside of something that goes once the rest is there. Until
   * then nobody can say of its last words that they stay.
   */
  stopsInside(text: string, whose: Whose): boolean;
  /** Leaves these words alone in this sentence, since the owner has put them back. The answer takes that back. */
  keep(words: KeptWords): () => void;
  /** Whether this part of a text is such a place. With `thread`, only a sentence of that thread counts. */
  isKept(text: string, at: { start: number; end: number }, thread?: string): boolean;
  /**
   * Puts these stand-ins in the place of these words in all that is redacted in their conversation, until the answer is
   * called: a value was found while a run still had it in its memory.
   */
  withhold(held: Held): () => void;
  /** Any value without such words and otherwise as it is. `args`: it is the words of a call. */
  withoutWithheld<T>(value: T, whose: Whose, whole?: 'args'): T;
}

/** Writes an audit row in the caller's transaction. Throws when it cannot, so that the caller's work fails too. */
export interface AuditSink {
  append(t: Tx, e: { kind: string; body: JsonObject }): void;
}

/** Implemented by the run engine (L03). */
export interface EngineControl {
  /** Work may be waiting in this thread. */
  notify(threadId: string): void;
  steer(runId: string, messageId: string): void;
  cancel(runId: string, by: string): void;
  /** Whether anything of this run is left to stop: also of one that is over, when what it began still works. */
  underWay(runId: string): boolean;
  /** The run that this owner message stops, if it does. */
  stopsRun(threadId: string, blocks: MessageBlock[]): string | null;
  /**
   * Stops these runs in the caller's transaction, and what the devices wrote that no run has read yet. It says how many
   * runs that were.
   */
  stopRunsOf(t: Tx, o: { devices: readonly string[]; runs: readonly string[]; by: string }): number;
  /** `expectedBackAt`: when the Mac is expected back, where the pause comes before a planned stop (R-343). */
  pause(by: string, expectedBackAt?: number): Promise<void>;
  resume(by: string): Promise<void>;
  /** One look at what became of an effect of which nobody knows it. It only reads, and what it finds stands in the action. */
  lookAgain(actionId: string): Promise<void>;
}

export interface CallContext {
  deviceId: string;
  kind: DeviceKind;
  epoch: number;
  signed?: OwnerBody;
  /** Verified by the gateway for this card and this exact answer. */
  provedAnswer?: true;
}

/** Marks a stand-in that only a development build may use as the owner of a port. */
export const STUB = Symbol('stub');
export const isStub = (v: unknown): boolean => typeof v === 'object' && v !== null && STUB in v;

// -- Forgetting and purging (L12, and L34 for the ledger)

/** Ids and digests, never text. `gitObjects`: the ids of the versions of files that held it. */
export interface PurgeEntry {
  v: 1;
  kind: 'purge';
  tombstoneId: string;
  at: number;
  refs: string[];
  digests: string[];
  gitObjects: string[];
  keepOldSets: boolean;
}
export interface ForgetEntry {
  v: 1;
  kind: 'forget' | 'forget_undone';
  tombstoneId: string;
  at: number;
  refs: string[];
  /** Begun by "This was not me": the files of `home/` keep every line. */
  notMe?: true;
}
/** A message that was seen deleted at its service (L37a). `digests`: of its ids, as rows get new ones. */
export interface ServiceDeleteEntry {
  v: 1;
  kind: 'service_delete';
  id: string;
  at: number;
  account: string;
  digests: string[];
}
export type MemoryLedgerEntry = PurgeEntry | ForgetEntry | ServiceDeleteEntry;
/** Of which the database holds a tombstone before the line is asked for, so that a start finishes them by itself. */
export type TombstoneEntry = PurgeEntry | ForgetEntry;

/** The lines that a backup from before them does not know (L34). Without it nothing is written down there. */
export interface RevocationLedger {
  /**
   * Resolves with the number of the line once it is on the disk, and, for a purge, once no backup that is under way
   * still holds a plain copy. A repeat adds no line.
   */
  append(e: TombstoneEntry): Promise<number>;
  /** By the id of the tombstone, the device or the key. */
  proof(id: string): Proof;
}

export interface PlaceItem {
  ref: string;
  kind: string;
  at: number;
  /** What it says, in the words of whoever wrote it. Empty when it holds none. */
  preview: string;
  /** What it is, in words for the owner: "Draft to Kim". Without it the purge card names its kind. */
  title?: string;
}
/** One place that holds content. The part that adds one registers it, in `wire`, through `Host.extend('purger', …)`. */
export interface PurgePlace {
  /** As in `proto/INVENTORY.md`: `facts.value`, `blobs/`. Several with spaces between. */
  name: string;
  /** How the ids of its own items begin, as `pic_`. `memory/purge/shown.ts` says which device may hear of each. */
  ids?: readonly RefStart[];
  find(text: string): Promise<PlaceItem[]>;
  /**
   * What stands under its own ids, for the card and to look for the same words elsewhere, one entry for each text.
   * `isShort`: the text could be anybody's, so what else holds it is shown to the owner and stays.
   */
  read?(refs: string[]): Promise<{ item: PlaceItem; text: string; isShort?: boolean }[]>;
  /** `digests` are those of the entry. Doing it again changes nothing, and it needs no network. */
  remove(refs: string[], tombstoneId: string, digests: string[]): Promise<void>;
  /** It goes only as a whole. */
  clearOnly?: boolean;
  /**
   * For rows that are worked out from other items: those that go with these refs, and digests of the form
   * `<name>:<space>:<HMAC>` by which `remove` knows the same item again in an older copy.
   */
  derived?(refs: string[]): Promise<{ items: PlaceItem[]; digests: string[] }>;
  /**
   * For rows that can come in once more from outside: keeps what may not, by where it came from, in the transaction that
   * writes the tombstone. `digests` are those of a line that is done again, and null for a new purge: an older copy of
   * the data knows less than the line does, so then the line alone counts. Gives the ones among them that it has kept.
   */
  bars?(t: Tx, refs: string[], tombstoneId: string, digests: string[] | null): string[];
  /** The digests by which the line of the ledger says the same. */
  barred?(r: Pick<Tx, 'prepare'>, tombstoneId: string): string[];
  /**
   * A forget of these ids, or its undo, in the transaction that writes or takes away the tombstone. It is offered every
   * id that a tombstone names; with `undone` only those that no other one still names.
   */
  hide?(t: Tx, refs: string[], tombstoneId: string, undone: boolean): void;
  dropDeleted?(e: ServiceDeleteEntry): Promise<void>;
}

export interface Purger {
  place(p: PurgePlace): void;
  /** In `wire`: a place that no purge searches or clears. The card names it as `name` while there is one. */
  leavesOut(name: string, isThere: () => boolean | Promise<boolean>): void;
  /** All so far, in order. */
  entries(): (PurgeEntry | ForgetEntry)[];
  /** Does again, in a store that may be older, what a line says. Bare `refs` are a purge. */
  reapply(
    e: MemoryLedgerEntry | { refs: string[] },
  ): Promise<{ tombstoneId: string; remaining: string[]; unresolved: string[] }>;
}
