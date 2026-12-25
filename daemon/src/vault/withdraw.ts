import type { Json, JsonObject, Labels, MessageBlock, Origin, QuestionCard } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { ActionPurge } from '../engine/types.ts';
import { idMaker } from '../ids.ts';
import { exactTarget } from '../policy/steps.ts';
import { type Swap, findsOf, inTheirs, isMarked, isSaid, swapped } from '../redact/withheld.ts';
import type { Clock, Redactor } from '../ports.ts';
import { threadUpdated } from '../runtime/session.ts';
import type { BlobStore, CardContent, EventRow, Row, SqlDriver, Store, Tx } from '../store/index.ts';
import { heldBy, readBlob } from '../tools/stored.ts';
import { type Source, sourceId } from './items.ts';

/*
 * A value that stood in plain words for a while goes out of everything that was made of them (R-312, step 5; SEC-101):
 * where it stood, the stand-in of its item stands. It is no purge of whole rows, as the rest of the conversation stays
 * and the bot goes on with it.
 *
 * How far it goes is decided by the value alone (`isMarked`). A marked one stands nowhere by chance, so it goes out of
 * the whole conversation. A plain one can be an ordinary word: it goes out of what was made after it was said, and never
 * out of other words of the owner, nor out of an approval that waits for something else.
 */

type Reader = Pick<SqlDriver, 'prepare'>;
const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** What is to go, and where the owner said it. */
export interface Words {
  threadId: string;
  source: Source;
  /** When it was said. */
  since: number;
  swaps: readonly Swap[];
  /** The texts as they were. */
  was: readonly string[];
  /** Other messages and answers of the owner that `first` changes as well. */
  others: readonly Source[];
}
interface Blob {
  table: 'steps' | 'sessions';
  column: 'result_blob' | 'observation_blob';
  id: string;
  sha256: string;
  /** What stands in it was known then: an answer of a model when it began, a result when it was written. */
  at: number;
  /** Of a tool: when it was called. A call that waits for the owner is older than what they said meanwhile. */
  called?: number;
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
  /** The first time that a marked value stands in the conversation; else when the words were said. */
  from: number;
  /** What was looked at. When the transaction finds another, all of it is done again. */
  seen: string;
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
  clock: () => Clock;
}
type First<T> = (t: Tx) => T | null;
/** `from`: the first time that the words may have been read. */
type Last<T> = (
  t: Tx,
  value: T,
  o: { seqs: number[]; threads: readonly string[]; from: number; tombstone: string },
) => void;

const TRIES = 5;
/** On the card of an approval that is no more. */
const WHY = 'Not done: a part of it went into your vault. Ask again if you still want it.';
const encode = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v));
const wordOf = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
const parsed = (v: unknown): Json => JSON.parse(String(v)) as Json;
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const inThreads = 'IN (SELECT value FROM json_each(?1))';
const again = (): XinuError =>
  new XinuError('conflict', 'The conversation went on at the same moment. Try again.', {
    reason: 'withdraw',
  });

/** Which of the swaps are for what was written at a time. */
interface Reach {
  at(time: number): readonly Swap[];
  marked: readonly Swap[];
  all: readonly Swap[];
}
function reachOf({ swaps, since }: Words): Reach {
  const all = swaps.filter((s) => s.words !== '');
  const marked = all.filter((s) => isMarked(s.words));
  return { all, marked, at: (time) => (time >= since ? all : marked) };
}

/** The blobs of a conversation since a time: its steps, and what its session began with. */
function blobsIn(r: Reader, threads: readonly string[], since: number): Blob[] {
  const list = JSON.stringify(threads);
  const steps = r
    .prepare(
      `SELECT s.id, s.result_blob AS blob, iif(s.kind = 'model', s.started_at, b.created_at) AS at,
         iif(s.kind = 'model', NULL, s.started_at) AS called
       FROM steps s JOIN runs r ON r.id = s.run_id JOIN blobs b ON b.sha256 = s.result_blob
       WHERE r.thread_id ${inThreads} AND iif(s.kind = 'model', s.started_at, b.created_at) >= ?2 ORDER BY s.id`,
    )
    .all([list, since]);
  const sessions = r
    .prepare(
      `SELECT id, observation_blob AS blob, created_at AS at FROM sessions
       WHERE thread_id ${inThreads} AND created_at >= ?2 AND observation_blob IS NOT NULL ORDER BY id`,
    )
    .all([list, since]);
  const of =
    (table: Blob['table'], column: Blob['column']) =>
    (x: Row): Blob => ({
      ...{ table, column, id: String(x['id']), sha256: String(x['blob']) },
      ...{ at: Number(x['at']), ...(typeof x['called'] === 'number' ? { called: x['called'] } : {}) },
    });
  return [...steps.map(of('steps', 'result_blob')), ...sessions.map(of('sessions', 'observation_blob'))];
}
const leftSince = (r: Reader, since: number): string[] =>
  r
    .prepare(
      "SELECT sha256 FROM blobs WHERE refs = 0 AND origin <> 'owner' AND created_at >= ? ORDER BY sha256",
    )
    .all([since])
    .map((x) => String(x['sha256']));
/** The conversation, and those of its helpers: a helper may have been told. */
const familyOf = (r: Reader, threadId: string): string[] => [
  ...new Set([
    threadId,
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
      `SELECT a.id, a.run_id, a.step_id, a.state, a.target, a.facts, a.receipt, a.payload_blob, a.created_at
       FROM actions a JOIN runs r ON r.id = a.run_id
       WHERE r.thread_id ${inThreads} AND a.created_at >= ?2 AND json_extract(a.target, '$.purged') IS NULL
       ORDER BY a.id`,
    )
    .all([JSON.stringify(threads), since]);
const seenOf = (blobs: readonly Blob[], actions: readonly Row[]): string =>
  JSON.stringify([blobs, actions.map((a) => [a['id'], a['state']])]);

/** The first time that one of these stands in the conversation. */
function firstOf(r: Reader, threads: readonly string[], swaps: readonly Swap[], since: number): number {
  if (swaps.length === 0) return since;
  const finds = findsOf(swaps);
  for (const e of r
    .prepare(`SELECT payload, at FROM events WHERE thread_id ${inThreads} AND at < ?2 ORDER BY seq`)
    .all([JSON.stringify(threads), since]))
    if (isSaid(String(e['payload']), finds)) return Number(e['at']);
  return since;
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
   * on; null from it: nothing is to be done. `last` gets the numbers of the events that say something else now. From here
   * on until the runs that are at work have ended, the redactor keeps the words out of all that is stored or sent, as a
   * run may have them in its memory.
   */
  async run<T>(o: Words, first: First<T>, last: Last<T>): Promise<T | null> {
    const family = this.#p.store().readTx((r) => familyOf(r, o.threadId));
    const release = this.#p.redactor().withhold({ threads: family, swaps: o.swaps, was: o.was });
    try {
      const done = await this.#run(o, first, last);
      if (done === null) release();
      else {
        this.#held.push({ threads: done.threads, release });
        this.#letGo();
      }
      return done?.value ?? null;
    } catch (e) {
      release();
      throw e;
    }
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

  async #run<T>(o: Words, first: First<T>, last: Last<T>): Promise<{ value: T; threads: string[] } | null> {
    const reach = reachOf(o);
    const tombstone = idMaker(this.#p.clock())('tmb');
    for (let n = 1; ; n++) {
      const w = await this.#prepare(o, reach);
      try {
        return this.#p.store().tx((t) => {
          const value = first(t);
          if (value === null) return null;
          const seqs = this.#apply(t, w, o, reach, tombstone);
          last(t, value, { seqs, threads: w.threads, from: w.from, tombstone });
          return { value, threads: w.threads };
        });
      } catch (e) {
        const isLate = e instanceof XinuError && e.details?.['reason'] === 'withdraw';
        if (!isLate || n === TRIES) throw e;
      }
    }
  }

  async #prepare(o: Words, reach: Reach): Promise<Withdrawal> {
    const { store, blobs } = this.#p;
    const [threads, from, own, acts, left, run] = store().readTx((r) => {
      const threads = familyOf(r, o.threadId);
      const from = firstOf(r, threads, reach.marked, o.since);
      const rows = [blobsIn(r, threads, from), actionsIn(r, threads, from), leftSince(r, from)] as const;
      return [threads, from, ...rows, runOf(r, o.source)] as const;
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
      const id = String(a['id']);
      if (!holds(reach.at(Number(a['created_at'])))) continue;
      const waited = a['state'] === 'proposed' || a['state'] === 'approved';
      if (!waited || a['run_id'] === run || holds(reach.marked)) w.actions.push({ id, waited });
      else {
        actions.add(id);
        for (const step of store().readTx((r) => stepsOf(r, a))) steps.add(step);
      }
    }
    w.waits = { actions, steps };
    for (const b of own) {
      const isWaiting = steps.has(b.id);
      const change = await this.#changed(b, isWaiting ? reach.marked : reach.at(b.at), {
        was: o.was,
        call: isWaiting || (b.called ?? b.at) < o.since ? reach.marked : reach.all,
      });
      if (change !== null) w.blobs.push(change);
    }
    const finds = findsOf(reach.all);
    for (const sha256 of left) if (await this.#holds(sha256, finds)) w.left.push(sha256);
    return w;
  }

  /** Whether a file that nothing names has one of the words. */
  async #holds(sha256: string, finds: ReturnType<typeof findsOf>): Promise<boolean> {
    try {
      return isSaid(new TextDecoder().decode(await readBlob(this.#p.blobs(), sha256)), finds);
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return false;
      throw e;
    }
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
    let bytes: Uint8Array;
    try {
      bytes = await readBlob(blobs(), b.sha256);
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
    const value = parsed(new TextDecoder().decode(bytes));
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

  /** Gives the numbers of the events that say something else now. */
  #apply(t: Tx, w: Withdrawal, o: Words, reach: Reach, tombstone: string): number[] {
    const { blobs, actions } = this.#p;
    if (seenOf(blobsIn(t, w.threads, w.from), actionsIn(t, w.threads, w.from)) !== w.seen) throw again();
    for (const b of w.blobs) {
      for (const x of b.wholes) {
        blobs().putIn(t, x.data, x.about);
        blobs().addRef(t, x.to);
        blobs().dropNow(t, x.from);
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
    return new Rows(t, w, o, reach).change();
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

/** The rows of the conversation, after `first` has written what the owner said. */
class Rows {
  readonly #t: Tx;
  readonly #w: Withdrawal;
  readonly #o: Words;
  readonly #reach: Reach;
  readonly #list: string;
  /** What the owner said, as it stands now: messages by their blocks, cards by their answer. */
  readonly #said = new Map<string, Json>();
  readonly #owners: ReadonlySet<string>;
  readonly #blank: ReadonlyMap<string, boolean>;

  constructor(t: Tx, w: Withdrawal, o: Words, reach: Reach) {
    [this.#t, this.#w, this.#o, this.#reach] = [t, w, o, reach];
    this.#list = JSON.stringify(w.threads);
    this.#owners = new Set(
      this.#rows(
        `SELECT id FROM messages WHERE thread_id ${inThreads} AND role = 'owner' AND source = 'owner'`,
      ).map((m) => String(m['id'])),
    );
    this.#blank = new Map(w.actions.map((a) => [a.id, a.waited]));
    for (const s of [o.source, ...o.others]) {
      const [table, column] = 'messageId' in s ? ['messages', 'blocks'] : ['cards', 'body'];
      const row = t.prepare(`SELECT ${column} AS said FROM ${table} WHERE id = ?`).get([sourceId(s)]);
      if (row !== undefined) this.#said.set(sourceId(s), parsed(row['said']));
    }
  }

  change(): number[] {
    const seqs = this.#t.rewriteEvents(null, (p, e) => this.#event(p, e), this.#w.threads);
    this.#messages();
    this.#cards();
    this.#titles();
    this.#t.rewriteUnsent(this.#w.threads, (v) => swapped(v, this.#reach.marked));
    this.#views();
    return seqs;
  }

  #rows(sql: string): Row[] {
    return this.#t.prepare(sql).all([this.#list]);
  }

  #event(payload: Json, { type, at }: Pick<EventRow, 'type' | 'at'>): Json {
    if (!isObject(payload)) return payload;
    const { message, messageId, blockIndex, card, actionId } = payload;
    const all = this.#reach.at(at);
    if (isObject(message) && this.#owners.has(wordOf(message['id']))) {
      const blocks = this.#said.get(wordOf(message['id']));
      return blocks === undefined ? payload : { ...payload, message: { ...message, blocks } };
    }
    if (type === 'message.block' && this.#owners.has(wordOf(messageId))) {
      const block = (this.#said.get(wordOf(messageId)) as Json[] | undefined)?.[Number(blockIndex)];
      return block === undefined ? payload : { ...payload, block };
    }
    if (isObject(card)) {
      const body = isObject(card['body']) ? card['body'] : {};
      const next = this.#card(wordOf(card['id']), body, all);
      return { ...payload, card: { ...swapped(card, all, OWN_STAY), body: next } };
    }
    const waits = typeof actionId === 'string' && this.#w.waits.actions.has(actionId);
    return swapped(payload, waits ? this.#reach.marked : all, OWN_STAY);
  }

  /** The body of a card. The answer on it is the owner's. */
  #card(id: string, body: JsonObject, all: readonly Swap[]): JsonObject {
    const action = wordOf(body['actionId']);
    const next = swapped(body, this.#w.waits.actions.has(action) ? this.#reach.marked : all, OWN_STAY);
    // It names the digest of what was to be sent.
    if (this.#blank.has(action)) return { ...next, digestInput: '' };
    const said = this.#said.get(id);
    if (!isObject(said) || typeof body['answer'] !== 'string') return next;
    const { answer, answerRanges } = said as unknown as QuestionCard;
    delete next['answerRanges'];
    return {
      ...next,
      answer: answer ?? '',
      ...(answerRanges === undefined ? {} : { answerRanges: answerRanges as unknown as Json }),
    };
  }

  #messages(): void {
    for (const m of this.#rows(
      `SELECT id, blocks, created_at FROM messages
       WHERE thread_id ${inThreads} AND NOT (role = 'owner' AND source = 'owner')`,
    )) {
      const blocks = parsed(m['blocks']);
      const next = swapped(blocks, this.#reach.at(Number(m['created_at'])), { chips: true });
      if (!isSame(next, blocks)) this.#t.rewriteMessage(String(m['id']), next as unknown as MessageBlock[]);
    }
  }

  #cards(): void {
    const changed = this.#t.prepare(
      `SELECT max(at) AS at FROM events WHERE type = 'card.updated' AND thread_id = ?
         AND json_extract(payload, '$.card.id') = ?`,
    );
    for (const c of this.#rows(
      `SELECT id, thread_id, kind, body, fallback, created_at FROM cards WHERE thread_id ${inThreads}`,
    )) {
      const id = String(c['id']);
      let at = Number(c['created_at']);
      // A question and an approval are written once. Another card can say something new later.
      if (at < this.#o.since && c['kind'] !== 'question' && c['kind'] !== 'approval')
        at = Math.max(at, Number(changed.get([String(c['thread_id']), id])?.['at'] ?? 0));
      const [body, all] = [parsed(c['body']) as JsonObject, this.#reach.at(at)];
      let next = this.#card(id, body, all);
      if (this.#blank.get(wordOf(body['actionId'])) === true && c['kind'] === 'approval')
        next = { ...next, summary: `${wordOf(next['summary'])}\n${WHY}` };
      const words = typeof c['fallback'] === 'string' ? c['fallback'] : undefined;
      const fallback = words === undefined ? undefined : swapped(words, all);
      if (isSame(next, body) && fallback === words) continue;
      this.#t.updateCard(id, {
        body: next as unknown as CardContent['body'],
        ...(fallback === undefined ? {} : { fallback }),
      });
    }
  }

  #titles(): void {
    const first = this.#t.prepare(
      `SELECT min(at) AS at FROM events WHERE thread_id = ? AND json_extract(payload, '$.thread.title') = ?`,
    );
    for (const x of this.#rows(`SELECT id, title FROM threads WHERE id ${inThreads}`)) {
      const [id, title] = [String(x['id']), String(x['title'])];
      if (swapped(title, this.#reach.all) === title) continue;
      const { at } = first.get([id, title]) ?? {};
      const next = swapped(title, typeof at === 'number' ? this.#reach.at(at) : this.#reach.all);
      if (next === title) continue;
      this.#t.prepare('UPDATE threads SET title = ? WHERE id = ?').run([next, id]);
      threadUpdated(this.#t, id);
    }
  }

  #views(): void {
    for (const [table, column, isJson, time, where] of VIEW_TEXTS)
      for (const v of this.#rows(
        `SELECT rowid AS n, ${column} AS text, ${time} AS at FROM ${table} WHERE ${where} AND ${column} IS NOT NULL`,
      )) {
        const text = String(v['text']);
        const swaps = this.#reach.at(Number(v['at']));
        const next = isJson
          ? JSON.stringify(swapped(parsed(text), swaps, column === 'state' ? { whole: 'all' } : {}))
          : swapped(text, swaps);
        if (next !== text && (!isJson || !isSame(parsed(text), parsed(next))))
          this.#t.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run([next, Number(v['n'])]);
      }
  }
}
/** The owner's words in a copy stay: what changes in them, `first` has written. */
const OWN_STAY = { chips: true, owner: null } as const;

/** The screens that a bot composed in the conversation, each with the time of its newest words. */
const OF_VIEW = `view_id IN (SELECT id FROM views WHERE thread_id ${inThreads})`;
const NEWEST = '(SELECT max(r.created_at) FROM view_revs r WHERE r.view_id = views.id)';
const VIEW_TEXTS = [
  ['views', 'title', false, NEWEST, `thread_id ${inThreads}`],
  ['views', 'name', false, NEWEST, `thread_id ${inThreads}`],
  ['views', 'body', true, NEWEST, `thread_id ${inThreads}`],
  ['view_revs', 'body', true, 'created_at', OF_VIEW],
  ['view_revs', 'change', false, 'created_at', OF_VIEW],
  ['view_state', 'state', true, 'created_at', OF_VIEW],
] as const;

/** A step without the parts that only its provider can read. */
function withoutThoughts(v: Json): Json {
  if (!isObject(v) || !isObject(v['output']) || !Array.isArray(v['output']['parts'])) return v;
  const parts = v['output']['parts'].filter(
    (p) => !isObject(p) || !isObject(p['block']) || p['block']['type'] !== 'provider_state',
  );
  return { ...v, output: { ...v['output'], parts } };
}
