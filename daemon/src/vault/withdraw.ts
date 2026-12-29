import type { Json, JsonObject, Labels, Origin } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { ActionPurge } from '../engine/types.ts';
import { idMaker } from '../ids.ts';
import type { Indexer } from '../memory/indexer.ts';
import type { DataPurger, Gathered } from '../memory/purge/purger.ts';
import { exactTarget } from '../policy/steps.ts';
import { type Finds, type Swap, findsOf, inTheirs, isSaid, swapped } from '../redact/withheld.ts';
import type { Clock, Redactor } from '../ports.ts';
import { UPLOADED, replaceFile } from '../store/file-records.ts';
import { withForks } from '../store/forks.ts';
import type { BlobStore, EventRow, Row, SqlDriver, Store, Tx } from '../store/index.ts';
import { heldBy, readBlob } from '../tools/stored.ts';
import { type Source, sourceId } from './items.ts';
import { Reach } from './reach.ts';
import { type Stands, leftIn, textOf, whereItStands } from './space-scan.ts';
import { DRAFT_AT, DRAFT_FILES } from './withdraw-drafts.ts';
import { Rows } from './withdraw-rows.ts';
import { rewriteSpace } from './withdraw-space.ts';
import { inThreads, isObject, isSame, parsed } from './withdraw-values.ts';

/*
 * A value that stood in plain words for a while goes out of everything that was made of them (R-312, step 5; SEC-101;
 * R-545): where it stood, the stand-in of its item stands. It is no purge of whole rows, as the rest of the conversation
 * stays and the bot goes on with it. Only what memory made of it goes as a whole, by the purger.
 *
 * How far it goes is decided by the value alone (`Reach`). A marked one stands nowhere by chance, so it goes out of the
 * whole space. A plain one can be an ordinary word: it goes out of what was made after it was said, and elsewhere only
 * where it stands as this secret. It never goes out of other words of the owner, nor out of an approval that waits for
 * something else.
 */

type Reader = Pick<SqlDriver, 'prepare'>;

/** What is to go, and where the owner said it. */
export interface Words {
  threadId: string;
  space: string;
  /** Null: the message is not stored yet, and it never will be with these words. */
  source: Source | null;
  /** From when on somebody may have repeated the words of the source. `Infinity`: nobody has seen them there. */
  since: number;
  swaps: readonly Swap[];
  /** The texts as they were. */
  was: readonly string[];
  /** Other messages and answers of the owner that `first` changes as well. */
  others: readonly Source[];
  /** From a device that may be a stranger's: only what was made of these words here goes, and nothing before or elsewhere. */
  isInQuestion?: boolean;
}
interface Blob {
  table: 'steps' | 'sessions' | (typeof DRAFT_FILES)[number][0];
  column: 'result_blob' | 'observation_blob' | (typeof DRAFT_FILES)[number][1];
  id: string;
  sha256: string;
  /** What stands in it was known then: an answer of a model when it began, a result when it was written. */
  at: number;
  threadId: string;
  /** When its file was written. */
  written: number;
  /** Of a tool: when it was called. A call that waits for the owner is older than what they said meanwhile. */
  called?: number;
  /** A text by itself, and what sends it. */
  draft?: { action: string | null };
}
interface NewBlob extends Blob {
  data: Uint8Array;
  about: { mediaType: string; origin: Origin; labels: Labels };
  /** The whole texts of what was cut in it, which the blob names and keeps. */
  wholes: { from: string; to: string; data: Uint8Array; about: NewBlob['about'] }[];
}
/** What was read and worked out before the transaction, as files are read apart from it. */
interface Withdrawal {
  threads: string[];
  /** The first time that the words stand somewhere; else when they were said. */
  from: number;
  /** What was looked at: each step with its file, and each action with its state. */
  seen: Map<string, string>;
  blobs: NewBlob[];
  actions: { id: string; waited: boolean }[];
  /** An approval waits for the owner's word on something else, so it stays as they saw it, with the steps that made it. */
  waits: Waits;
  /** Earlier states of a step, which nothing names any more and which the daily sweep would take. */
  left: string[];
}
interface Waits {
  actions: ReadonlySet<string>;
  steps: ReadonlySet<string>;
}

export interface WithdrawParts {
  store: () => Store;
  blobs: () => BlobStore;
  actions: () => ActionPurge;
  redactor: () => Redactor;
  indexer: () => Pick<Indexer, 'put'> | null;
  clock: () => Clock;
  purger: () => Pick<DataPurger, 'gather' | 'begin' | 'resume'>;
}
/** Ordinary words alone are reported without a removal. */
export type Withdrawn = { tombstone: null; left: number } | Removed;
interface Removed {
  /** The events that say something else now. */
  seqs: number[];
  /** The conversations, cards and views that a device can have with the old words, on its screen or among its notices. */
  reworded: string[];
  threads: readonly string[];
  /** The first time that the words may have been read. */
  from: number;
  tombstone: string;
  /** Places where a word stands that can be an ordinary one, and that nothing says to be the secret. */
  left: number;
}
/** A withdrawal that is worked out, for one transaction. */
export interface Plan {
  /** After the owner's words were written as they are from here on. Null: the value stood nowhere. */
  apply(t: Tx): Withdrawn | null;
  /** After the commit. Until the runs that are at work have ended, the redactor keeps the words out of what they give. */
  done(): void;
  /** Nothing was committed. */
  release(): void;
}
/** Where the words stand, which is looked up before they are sealed. */
export interface Looked {
  /** Since when nothing new holds them. */
  at: number;
  stands: Stands;
  memory: Gathered | null;
  release: () => void;
}
/** What is kept of the words while they are taken out. */
interface Held extends Looked {
  reach: Reach;
  tombstone: string;
  threads: readonly string[];
}
type First<T> = (t: Tx) => T | null;
/** `o`: null when the value stood nowhere. */
type Last<T> = (t: Tx, value: T, o: Withdrawn | null) => void;
const nothingToRewrite = (o: Words, { stands }: Held): boolean =>
  o.since === Infinity &&
  stands.threads.size === 0 &&
  stands.memory.length === 0 &&
  stands.searches.length === 0 &&
  stands.rows.length === 0;

const TRIES = 5;
const encode = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v));
const again = (): XinuError =>
  new XinuError('conflict', 'The conversation went on at the same moment. Try again.', {
    reason: 'withdraw',
  });

/** The conversation went on while the withdrawal was worked out, so it is to be worked out anew. */
export const isLate = (e: unknown): boolean => e instanceof XinuError && e.details?.['reason'] === 'withdraw';

/** The blobs of a conversation since a time: its steps, what its session began with, and the texts of its drafts. */
function blobsIn(r: Reader, threads: readonly string[], since: number): Blob[] {
  const list = JSON.stringify(threads);
  const steps = r
    .prepare(
      `SELECT s.id, r.thread_id AS thread, b.created_at AS written, s.result_blob AS blob, iif(s.kind = 'model', s.started_at, b.created_at) AS at,
         iif(s.kind = 'model', NULL, s.started_at) AS called
       FROM steps s JOIN runs r ON r.id = s.run_id JOIN blobs b ON b.sha256 = s.result_blob
       WHERE r.thread_id ${inThreads} AND iif(s.kind = 'model', s.started_at, b.created_at) >= ?2 ORDER BY s.id`,
    )
    .all([list, since]);
  const sessions = r
    .prepare(
      `SELECT x.id, x.thread_id AS thread, b.created_at AS written, x.observation_blob AS blob, x.created_at AS at
       FROM sessions x JOIN blobs b ON b.sha256 = x.observation_blob
       WHERE x.thread_id ${inThreads} AND x.created_at >= ?2 ORDER BY x.id`,
    )
    .all([list, since]);
  const of =
    (table: Blob['table'], column: Blob['column']) =>
    (x: Row): Blob => ({
      ...{ table, column, id: String(x['id']), sha256: String(x['blob']) },
      ...{ threadId: String(x['thread']), written: Number(x['written']) },
      ...{ at: Number(x['at']), ...(typeof x['called'] === 'number' ? { called: x['called'] } : {}) },
    });
  const drafts = DRAFT_FILES.flatMap(([table, column, draft]) =>
    r
      .prepare(
        `SELECT x.id, d.thread_id AS thread, d.action_id AS action, b.created_at AS written, x.${column} AS blob,
           ${DRAFT_AT} AS at
         FROM ${table} x JOIN drafts d ON d.id = ${draft} JOIN blobs b ON b.sha256 = x.${column}
         WHERE d.thread_id ${inThreads} AND ${DRAFT_AT} >= ?2 ORDER BY x.id`,
      )
      .all([list, since])
      .map((x): Blob => ({
        ...of(table, column)(x),
        draft: { action: typeof x['action'] === 'string' ? x['action'] : null },
      })),
  );
  return [
    ...steps.map(of('steps', 'result_blob')),
    ...sessions.map(of('sessions', 'observation_blob')),
    ...drafts,
  ];
}
/** Files that nothing names. One that the owner has sent up and not put into a message yet is theirs, whoever had it first. */
const leftSince = (r: Reader, since: number): string[] =>
  r
    .prepare(
      `SELECT sha256 FROM blobs WHERE refs = 0 AND origin <> 'owner' AND created_at >= ?
         AND sha256 NOT IN (${UPLOADED}) ORDER BY sha256`,
    )
    .all([since])
    .map((x) => String(x['sha256']));
/** The conversation, those that go on from it, and those of its helpers: a helper may have been told. */
const familyOf = (r: Reader, threadId: string): string[] => [
  ...new Set([
    ...withForks(r, [threadId]),
    ...r
      .prepare(
        `SELECT DISTINCT thread_id FROM runs WHERE root_id IN (SELECT root_id FROM runs WHERE thread_id = ?)
           AND parent_id IS NOT NULL`,
      )
      .all([threadId])
      .map((x) => String(x['thread_id'])),
  ]),
];
const actionsIn = (r: Reader, threads: readonly string[], since: number): Row[] =>
  r
    .prepare(
      `SELECT a.id, a.run_id, a.step_id, a.state, a.target, a.facts, a.receipt, a.payload_blob, a.created_at,
         r.thread_id
       FROM actions a JOIN runs r ON r.id = a.run_id
       WHERE r.thread_id ${inThreads} AND a.created_at >= ?2 AND json_extract(a.target, '$.purged') IS NULL
       ORDER BY a.id`,
    )
    .all([JSON.stringify(threads), since]);
const threadsOf = (r: Reader, space: string): string[] =>
  r
    .prepare('SELECT id FROM threads WHERE space = ?')
    .all([space])
    .map((x) => String(x['id']));
const keyOf = (b: Blob): string => `${b.table}.${b.column}:${b.id}`;
const seenOf = (blobs: readonly Blob[], actions: readonly Row[]): Map<string, string> =>
  new Map([
    ...blobs.map((b) => [keyOf(b), b.sha256] as const),
    ...actions.map((a) => [String(a['id']), String(a['state'])] as const),
  ]);
/** Whether what was worked out still holds. What is new since the words are held back has them nowhere. */
function isAsSeen(w: Withdrawal, blobs: readonly Blob[], actions: readonly Row[], heldAt: number): boolean {
  const now = seenOf(blobs, actions);
  const isSettled = (key: string, at: number): boolean => w.seen.get(key) === now.get(key) || at > heldAt;
  return (
    w.blobs.every((b) => now.get(keyOf(b)) === b.sha256) &&
    [...w.actions.map((a) => a.id), ...w.waits.actions].every((id) => now.get(id) === w.seen.get(id)) &&
    blobs.every((b) => isSettled(keyOf(b), b.written)) &&
    actions.every((a) => isSettled(String(a['id']), Number(a['created_at'])))
  );
}
/** The run that was given these words. */
function runOf(r: Reader, s: Source): string | null {
  const table = 'messageId' in s ? 'messages' : 'cards';
  const row = r.prepare(`SELECT run_id FROM ${table} WHERE id = ?`).get([sourceId(s)]);
  return row === undefined || row['run_id'] === null ? null : String(row['run_id']);
}
/** The step that asks for the action, and the answer of the model that holds the call. */
function stepsOf(r: Reader, a: Row): string[] {
  const before = r
    .prepare(
      `SELECT id FROM steps WHERE run_id = ?1 AND kind = 'model' AND n < (SELECT n FROM steps WHERE id = ?2)
       ORDER BY n DESC LIMIT 1`,
    )
    .get([String(a['run_id']), String(a['step_id'])]);
  return [String(a['step_id']), ...(before === undefined ? [] : [String(before['id'])])];
}

/** Takes words out of a conversation, wherever it is stored. */
export class Withdrawals {
  readonly #p: WithdrawParts;
  /** Conversations with a run that had read the words, and what lets the redactor forget them. */
  #held: { threads: readonly string[]; release: () => void }[] = [];

  constructor(p: WithdrawParts) {
    this.#p = p;
  }

  /**
   * `first` runs in the same transaction, before anything is taken out, and writes what the owner said as it is from here
   * on; null from it: nothing is to be done. From here on until the runs that are at work have ended, the redactor keeps
   * the words out of all that is stored or sent, as a run may have them in its memory.
   */
  async run<T>(o: Words, first: First<T>, last: Last<T>): Promise<T | null> {
    const held = await this.#hold(o);
    try {
      for (let n = 1; ; n++) {
        const w = await this.#prepare(o, held);
        try {
          const done = this.#p.store().tx((t) => {
            const value = first(t);
            if (value !== null) last(t, value, this.#apply(t, w, o, held));
            return value;
          });
          if (done === null) held.release();
          else this.#done(held, w?.threads ?? []);
          return done;
        } catch (e) {
          if (!isLate(e) || n === TRIES) throw e;
        }
      }
    } catch (e) {
      held.release();
      throw e;
    }
  }
  /**
   * Looks where the words stand, for a plan that is made once they are sealed. It can take a while, and between the seal
   * and the transaction the vault must stay as it is.
   */
  look(
    o: Omit<Words, 'swaps' | 'others' | 'isInQuestion'>,
    values: readonly { words: string; title: string }[],
  ): Promise<Looked> {
    const swaps = values.map(({ words, title }) => ({ words, item: '', standIn: `[vault: ${title}]` }));
    return this.#hold({ ...o, swaps, others: [] });
  }
  /** The same for a transaction of somebody else. An error of `apply` that `isLate` tells of asks for another plan. */
  async plan(o: Words, looked: Looked): Promise<Plan> {
    const held = await this.#hold(o, looked);
    try {
      const w = await this.#prepare(o, held);
      if (w === null) held.release();
      return {
        apply: (t) => this.#apply(t, w, o, held),
        done: () => {
          if (w !== null) this.#done(held, w.threads);
        },
        release: held.release,
      };
    } catch (e) {
      held.release();
      throw e;
    }
  }

  /** From here on nothing new holds the words. Looks where they stand. */
  async #hold(o: Words, looked?: Looked): Promise<Held> {
    const { store, blobs, redactor, clock, purger } = this.#p;
    const [family, space] = store().readTx((r) => [familyOf(r, o.threadId), threadsOf(r, o.space)] as const);
    const reach = new Reach(o, family);
    const others = space.filter((id) => !reach.isHere(id));
    const ends = [
      redactor().withhold({ threads: family, swaps: reach.at(o.threadId, clock().now()), was: o.was }),
      redactor().withhold({ threads: others, swaps: reach.least(null) }),
    ];
    const release = (): void => ends.forEach((end) => end());
    const about = { reach, threads: [...family, ...others], release, tombstone: idMaker(clock())('tmb') };
    if (looked !== undefined) {
      looked.release();
      return { ...looked, ...about };
    }
    try {
      const at = clock().now();
      const stands = await whereItStands({ store: store(), blobs: blobs() }, o.space, reach);
      const memory = stands.memory.length === 0 ? null : await purger().gather(stands.memory);
      return { at, stands, memory, ...about };
    } catch (e) {
      release();
      throw e;
    }
  }
  #done({ threads, release, memory }: Held, touched: readonly string[]): void {
    this.#held.push({ threads: [...new Set([...threads, ...touched])], release });
    this.#letGo();
    if (memory !== null) void this.#p.purger().resume();
  }
  /** Called with what was committed. */
  saw(events: readonly EventRow[]): void {
    if (this.#held.length > 0 && events.some((e) => e.type === 'run.state')) this.#letGo();
  }
  #letGo(): void {
    const isAtWork = (threads: readonly string[]): boolean =>
      this.#p
        .store()
        .readTx(
          (r) =>
            r
              .prepare(`SELECT 1 AS n FROM runs WHERE thread_id ${inThreads} AND state = 'running' LIMIT 1`)
              .get([JSON.stringify(threads)]) !== undefined,
        );
    this.#held = this.#held.filter((h) => {
      if (isAtWork(h.threads)) return true;
      h.release();
      return false;
    });
  }

  async #prepare(o: Words, held: Held): Promise<Withdrawal | null> {
    if (nothingToRewrite(o, held)) return null;
    const { reach, stands } = held;
    const { store, blobs } = this.#p;
    const from = Math.min(o.since, ...stands.threads.values());
    const [threads, own, acts, left, run] = store().readTx((r) => {
      const family = o.since === Infinity ? [] : familyOf(r, o.threadId);
      const threads = [...new Set([...family, ...stands.threads.keys()])];
      const rows = [blobsIn(r, threads, from), actionsIn(r, threads, from), leftSince(r, from)] as const;
      return [threads, ...rows, o.source === null ? null : runOf(r, o.source)] as const;
    });
    const w: Withdrawal = {
      ...{ threads, from, seen: seenOf(own, acts), blobs: [], actions: [], left: [] },
      waits: { actions: new Set(), steps: new Set() },
    };
    const [actions, steps] = [new Set<string>(), new Set<string>()];
    for (const a of acts) {
      const columns = [a['target'], a['facts'], a['receipt'] ?? ''].map(String);
      const payload = new TextDecoder().decode(await readBlob(blobs(), String(a['payload_blob'])));
      const holds = (swaps: readonly Swap[]): boolean => {
        const finds = findsOf(swaps);
        return [...columns, payload].some((text) => isSaid(text, finds));
      };
      const [id, threadId] = [String(a['id']), String(a['thread_id'])];
      if (!holds(reach.at(threadId, Number(a['created_at'])))) continue;
      const waited = a['state'] === 'proposed' || a['state'] === 'approved';
      if (!waited || a['run_id'] === run || holds(reach.least(threadId))) w.actions.push({ id, waited });
      else {
        actions.add(id);
        for (const step of store().readTx((r) => stepsOf(r, a))) steps.add(step);
      }
    }
    w.waits = { actions, steps };
    for (const b of own) {
      const least = reach.least(b.threadId);
      const isWaiting = steps.has(b.id) || actions.has(b.draft?.action ?? '');
      const change = await this.#changed(b, isWaiting ? least : reach.at(b.threadId, b.at), {
        was: o.was,
        call: isWaiting ? least : reach.at(b.threadId, b.called ?? b.at),
      });
      if (change !== null) w.blobs.push(change);
    }
    const finds = findsOf(o.since === Infinity ? reach.least(null) : reach.all);
    for (const sha256 of left) if (await this.#holds(sha256, finds)) w.left.push(sha256);
    return w;
  }

  /** Whether a file that nothing names has one of the words. */
  async #holds(sha256: string, finds: Finds): Promise<boolean> {
    const text = await textOf(this.#p.blobs(), sha256);
    return text !== null && isSaid(text, finds);
  }

  async #changed(
    b: Blob,
    swaps: readonly Swap[],
    { was, call }: { was: readonly string[]; call: readonly Swap[] },
  ): Promise<NewBlob | null> {
    if (swaps.length === 0) return null;
    const { store, blobs } = this.#p;
    const aboutOf = (sha256: string): NewBlob['about'] => {
      const row = store().readTx((r) =>
        r.prepare('SELECT media_type, origin, labels FROM blobs WHERE sha256 = ?').get([sha256]),
      );
      if (row === undefined) throw again();
      const labels = parsed(row['labels']) as unknown as Labels;
      return { mediaType: String(row['media_type']), origin: row['origin'] as Origin, labels };
    };
    const text = await textOf(blobs(), b.sha256);
    if (text === null) return null;
    if (b.draft !== undefined) {
      const clean = swapped(text, swaps);
      if (clean === text) return null;
      return { ...b, data: new TextEncoder().encode(clean), about: aboutOf(b.sha256), wholes: [] };
    }
    const value = parsed(text);
    let next = swapped(value, swaps, { owner: inTheirs(swaps, was) });
    if (isObject(next) && isObject(value) && isObject(value['call']))
      next = { ...next, call: swapped(value['call'], call) };
    const wholes: NewBlob['wholes'] = [];
    for (const from of new Set(isObject(value) ? heldBy(value) : [])) {
      const about = aboutOf(from);
      if (!about.mediaType.startsWith('text/')) continue;
      const whole = new TextDecoder().decode(await readBlob(blobs(), from));
      const clean = swapped(whole, swaps);
      if (clean === whole) continue;
      const data = new TextEncoder().encode(clean);
      const to = sha256Hex(data);
      wholes.push({ from, to, data, about });
      next = JSON.parse(JSON.stringify(next).replaceAll(from, to)) as Json;
    }
    if (isSame(next, value)) return null;
    // What a provider keeps of its own thoughts is closed to us, so it goes with the words that it may repeat.
    return { ...b, data: encode(withoutThoughts(next)), about: aboutOf(b.sha256), wholes };
  }

  #apply(t: Tx, w: Withdrawal | null, o: Words, held: Held): Withdrawn | null {
    const { at, reach, stands, memory, tombstone } = held;
    if (w === null) {
      const left = leftIn(t, o.space, reach);
      return left === 0 ? null : { tombstone: null, left };
    }
    const { blobs, actions, clock, purger } = this.#p;
    if (!isAsSeen(w, blobsIn(t, w.threads, w.from), actionsIn(t, w.threads, w.from), at)) throw again();
    for (const b of w.blobs) {
      for (const x of b.wholes) {
        blobs().putIn(t, x.data, x.about);
        blobs().addRef(t, x.to);
        blobs().dropNow(t, x.from);
        replaceFile(t, b.id, x.from, x.to);
      }
      const { sha256 } = blobs().putIn(t, b.data, b.about);
      blobs().addRef(t, sha256);
      blobs().dropNow(t, b.sha256);
      t.prepare(`UPDATE ${b.table} SET ${b.column} = ? WHERE id = ?`).run([sha256, b.id]);
      // The digest of the words of a call could be tried against guesses.
      if (b.table === 'steps') t.prepare('UPDATE steps SET args_digest = NULL WHERE id = ?').run([b.id]);
    }
    const drop = (sha256: string): void => {
      blobs().addRef(t, sha256);
      blobs().dropNow(t, sha256);
    };
    const unused = new Set(leftSince(t, w.from));
    for (const sha256 of w.left) if (unused.has(sha256)) drop(sha256);
    for (const { id } of w.actions) {
      const payload = String(
        t.prepare('SELECT payload_blob FROM actions WHERE id = ?').get([id])?.['payload_blob'],
      );
      blobs().addRef(t, payload);
      rewordNever(t, id, reach.all);
      actions().blank(t, id, tombstone, { digest: true });
      blobs().dropNow(t, payload);
    }
    const said = [...(o.source === null ? [] : [o.source]), ...o.others];
    const { seqs, reworded } = new Rows(t, w, { said, since: o.since, blobs: blobs() }, reach).change();
    t.prepare(
      "UPDATE recall_log SET query = '', items = '[]' WHERE id IN (SELECT value FROM json_each(?))",
    ).run([JSON.stringify(stands.searches)]);
    const { space, threadId } = o;
    const parts = { t, blobs: blobs(), clock: clock(), space, threadId, tombstone, threads: w.threads };
    rewriteSpace({ ...parts, indexer: this.#p.indexer() }, stands.rows, reach);
    if (memory !== null && memory.named.length > 0) purger().begin(t, memory, false);
    return { seqs, reworded, threads: w.threads, from: w.from, tombstone, left: leftIn(t, o.space, reach) };
  }
}

/** A "Never" names what it is about, also by the digest of its exact target. It goes on to speak of the same thing. */
function rewordNever(t: Tx, action: string, swaps: readonly Swap[]): void {
  const row = t
    .prepare('SELECT d.subject, a.target FROM denials d JOIN actions a ON a.id = d.id WHERE d.id = ?')
    .get([action]);
  if (row === undefined) return;
  const [subject, target] = [row['subject'], row['target']].map((v) =>
    swapped(parsed(v), swaps, { whole: 'all' }),
  ) as [JsonObject, JsonObject];
  const next = subject['kind'] === 'exact' ? exactTarget(target) : subject;
  if (!isSame(next, parsed(row['subject'])))
    t.prepare('UPDATE denials SET subject = ? WHERE id = ?').run([JSON.stringify(next), action]);
}

/** A step without the parts that only its provider can read. */
function withoutThoughts(v: Json): Json {
  if (!isObject(v) || !isObject(v['output']) || !Array.isArray(v['output']['parts'])) return v;
  const parts = v['output']['parts'].filter(
    (p) => !isObject(p) || !isObject(p['block']) || p['block']['type'] !== 'provider_state',
  );
  return { ...v, output: { ...v['output'], parts } };
}
