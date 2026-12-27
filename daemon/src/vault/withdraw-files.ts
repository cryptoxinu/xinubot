import type { Json, JsonObject, Labels, Origin } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { ActionPurge } from '../engine/types.ts';
import type { Indexer } from '../memory/indexer.ts';
import type { DataPurger, Gathered } from '../memory/purge/purger.ts';
import { exactTarget } from '../policy/steps.ts';
import { type Finds, type Swap, findsOf, inTheirs, isSaid, swapped } from '../redact/withheld.ts';
import type { Clock, Redactor } from '../ports.ts';
import { UPLOADED, replaceFile } from '../store/file-records.ts';
import { withForks } from '../store/forks.ts';
import type { BlobStore, Row, SqlDriver, Store, Tx } from '../store/index.ts';
import { heldBy, readBlob } from '../tools/stored.ts';
import { type Source, sourceId } from './items.ts';
import type { Reach } from './reach.ts';
import { type Stands, textOf } from './space-scan.ts';
import { DRAFT_AT, DRAFT_FILES } from './withdraw-drafts.ts';
import { inThreads, isObject, isSame, parsed } from './withdraw-values.ts';

/*
 * What goes with a value beside the rows of a conversation: the files of its steps, sessions and drafts, and its actions.
 * They are read and worked out before the transaction, as files are read apart from it.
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
export interface Blob {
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
export interface NewBlob extends Blob {
  data: Uint8Array;
  about: { mediaType: string; origin: Origin; labels: Labels };
  /** The whole texts of what was cut in it, which the blob names and keeps. */
  wholes: { from: string; to: string; data: Uint8Array; about: NewBlob['about'] }[];
}
/** What was read and worked out before the transaction, as files are read apart from it. */
export interface Withdrawal {
  threads: readonly string[];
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
/** Where the words stand, which is looked up before they are sealed. */
export interface Looked {
  /** Since when nothing new holds them. */
  at: number;
  stands: Stands;
  memory: Gathered | null;
  release: () => void;
}
/** What is kept of the words while they are taken out. */
export interface Held extends Looked {
  reach: Reach;
  tombstone: string;
  threads: readonly string[];
}
export const nothingToRewrite = (o: Words, { stands }: Held): boolean =>
  o.since === Infinity &&
  stands.threads.size === 0 &&
  stands.memory.length === 0 &&
  stands.searches.length === 0 &&
  stands.rows.length === 0;

const encode = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v));
export const again = (): XinuError =>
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
export const familyOf = (r: Reader, threadId: string): string[] => [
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

/** The conversations of which something can be another one afterwards. */
export const touchedBy = (r: Reader, o: Words, { stands }: Held): string[] => [
  ...new Set([...(o.since === Infinity ? [] : familyOf(r, o.threadId)), ...stands.threads.keys()]),
];
export const firstTime = (o: Words, { stands }: Held): number =>
  Math.min(o.since, ...stands.threads.values());

/** Works out what goes, and takes it out in the transaction that it is given. */
export class Files {
  readonly #p: WithdrawParts;

  constructor(p: WithdrawParts) {
    this.#p = p;
  }

  /** `only`: of these conversations alone, without the files that nothing names. */
  async prepare(o: Words, held: Held, only?: readonly string[]): Promise<Withdrawal | null> {
    if (nothingToRewrite(o, held)) return null;
    const { reach } = held;
    const { store, blobs } = this.#p;
    const from = firstTime(o, held);
    const [threads, own, acts, left, run] = store().readTx((r) => {
      const threads = only ?? touchedBy(r, o, held);
      const left = only === undefined ? leftSince(r, from) : [];
      const rows = [blobsIn(r, threads, from), actionsIn(r, threads, from), left] as const;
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
    w.left = await this.#leftWith(o, held, left);
    return w;
  }
  /** The files that nothing names and that have the words. */
  leftOver(o: Words, held: Held): Promise<string[]> {
    const from = firstTime(o, held);
    return this.#leftWith(
      o,
      held,
      this.#p.store().readTx((r) => leftSince(r, from)),
    );
  }
  async #leftWith(o: Words, { reach }: Held, left: readonly string[]): Promise<string[]> {
    const finds = findsOf(o.since === Infinity ? reach.least(null) : reach.all);
    const out: string[] = [];
    for (const sha256 of left) if (await this.#holds(sha256, finds)) out.push(sha256);
    return out;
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

  /** Whether all of it is as it was when it was worked out. */
  isAsSeen(t: Tx, w: Withdrawal, heldAt: number): boolean {
    return isAsSeen(w, blobsIn(t, w.threads, w.from), actionsIn(t, w.threads, w.from), heldAt);
  }
  /** The file of a step, a session or a draft, as it is from here on. */
  put(t: Tx, b: NewBlob): void {
    const { blobs } = this.#p;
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
  /** Whether it still has the file that was read. */
  isThere(t: Reader, b: Blob): boolean {
    const row = t.prepare(`SELECT ${b.column} AS blob FROM ${b.table} WHERE id = ?`).get([b.id]);
    return row?.['blob'] === b.sha256;
  }
  dropLeft(t: Tx, left: readonly string[], from: number): void {
    const { blobs } = this.#p;
    if (left.length === 0) return;
    const unused = new Set(leftSince(t, from));
    for (const sha256 of left)
      if (unused.has(sha256)) {
        blobs().addRef(t, sha256);
        blobs().dropNow(t, sha256);
      }
  }
  blank(t: Tx, id: string, { reach, tombstone }: Held): void {
    const { blobs, actions } = this.#p;
    const payload = String(
      t.prepare('SELECT payload_blob FROM actions WHERE id = ?').get([id])?.['payload_blob'],
    );
    blobs().addRef(t, payload);
    rewordNever(t, id, reach.all);
    actions().blank(t, id, tombstone, { digest: true });
    blobs().dropNow(t, payload);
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
