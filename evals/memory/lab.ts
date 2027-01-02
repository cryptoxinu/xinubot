import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { missingFrom } from '../../daemon/src/memory/embed/keeper.ts';
import { predicateOf, slug } from '../../daemon/src/memory/predicates.ts';
import type { Found } from '../../daemon/src/memory/retrieve/retriever.ts';
import { matchOf, plain, putTombstone } from '../../daemon/src/memory/tombstones.ts';
import type { Fact, FactKind, RecallItem, RecallQuery, SpaceContext } from '../../daemon/src/memory/types.ts';
import { TurnRecall } from '../../daemon/src/memory/turn.ts';
import type { ModelClient } from '../../daemon/src/models/types.ts';
import type { Prefix } from '../../daemon/src/prompt/types.ts';
import { part } from '../../daemon/src/runtime/history.ts';
import { type CaptureLab, captureLab, isOver, item } from '../../daemon/test/support/capture-lab.ts';
import { contextOf, settled } from '../../daemon/test/support/memory-lab.ts';
import { NO_LABELS } from '../../daemon/test/support/temp-store.ts';
import { yamlFile } from '../../daemon/test/support/yaml-file.ts';
import { buildWorld } from '../memory-bakeoff/world.ts';

export type Space = 'work' | 'personal';
/** Something that the owner says, and what a good writer finds in it. */
export interface Told {
  say: string;
  subject: string;
  predicate: string;
  value: string;
  kind?: FactKind;
  reason?: string;
  due?: string;
  sensitive?: boolean;
  about?: 'person' | 'bot' | 'work';
  stance?: string;
  /** `assistant`: the bot promised it in its own answer. */
  by?: 'owner' | 'assistant';
  /** The owner says who shall know it, and `span` are the words by which they mean it. */
  who?: 'only_you' | 'everyone';
  span?: string;
  /** Literal subject or timing in the scripted reading, where the fact alone leaves it out. */
  whose?: string;
  schedule?: string;
}
export interface Placed extends Told {
  id: string;
  space: Space;
  bot: string;
  day: number;
}
export interface World {
  owner: string;
  bots: { slug: string; spaces: Space[] }[];
  entities: string[];
  facts: Placed[];
  changes: { of: string; day: number; say: string; value: string }[];
  conflicts: { of: string; origin: Fact['origin']; value: string }[];
  sensitive: Placed[];
  canaries: (Placed & { only: 'bot' | 'space' })[];
  forget: string[];
}
interface Ask {
  of: string;
  ask: string;
  apart?: boolean;
}
export interface Pause extends Partial<Omit<Told, 'say'>> {
  say: string;
  answer: string;
  ask: string;
  needs: string;
}
export interface Questions {
  recall: Ask[];
  paraphrase: Ask[];
  /** More of them, by which no limit was chosen. */
  fresh: Ask[];
  continuity: { of: string; bot: string }[];
  none: { space: Space; ask: string; subject: string; predicate: string }[];
  pause: Pause[];
  small_talk: string[];
  acknowledgements: string[];
  own_subject: { bot: string; space: Space; openings: string[]; subjects: string[] };
}
export type SaidLine = Omit<Told, 'say'> & {
  text: string;
  previous?: string;
  pasted?: boolean;
  expect: 'row' | 'unsure' | 'none';
};
/** Something known, and new words that a reading takes for news of it. `over`: they say that all of it ends, now. */
export interface EndLine {
  known: Told;
  new: Told;
  over: boolean;
}
/** `everywhere`: by rule 7 it holds in every space. The set says so, not the writer that is measured. */
export type Thing = Told & { space?: Space; everywhere?: true };

const read = <T>(name: string): T => yamlFile<T>(join(import.meta.dirname, name));
export const world = (): World => read('world.yaml');
export const questions = (): Questions => read('questions.yaml');
export const said = (): SaidLine[] => read('said.yaml');
export const keep = (): { expected: Thing[]; chatter: string[] } => read('keep.yaml');
export const ends = (): EndLine[] => read('ends.yaml');
export const scope = (): { things: Thing[] } => read('scope.yaml');

export const DAY = 86_400_000;
export type After = Pick<TestContext, 'after'>;
/** The vectors of texts by a real model; without it the words of the tests decide what is alike. */
export type Embed = (texts: string[]) => Promise<Int8Array[]>;

export interface EvalLab extends CaptureLab {
  /** What the scripted writer finds: every one of these whose words stand in what it reads. */
  known: Told[];
  /** Puts rows of an invented half life around what is measured. */
  fill(rows: number, seed: number): void;
  /** Makes the vectors that are missing. */
  embedNew(): Promise<void>;
  /** Makes the vectors of questions beforehand, so that their time is not measured with the store's. */
  ready(texts: string[]): Promise<void>;
  /** What a turn of this bot recalls. A question of the owner's own counts as a clear need. */
  ask(text: string, o: Partial<AskOptions>): Promise<Found>;
  /** Begins the session of a chat with these words in its fixed part. */
  session(threadId: string, words: string): void;
  /** What a turn is given when the owner says this, by the very part that gives it in the daemon. */
  turn(threadId: string, text: string): Promise<string>;
  /** What of these rows a bot may read at all, however it searches. */
  mayRead(ids: string[], ctx: SpaceContext, onBehalfOf?: string): RecallItem[];
  inForce(where?: string): Fact[];
  forget(ids: string[]): void;
}
export interface AskOptions extends Pick<RecallQuery, 'limit' | 'purpose' | 'onBehalfOf'> {
  bot: string;
  space: string;
  threadId: string;
  /** `clean`: typed by the owner; `untrusted`: the same after text from outside; null: nobody watches. */
  own: 'clean' | 'untrusted' | null;
  previous: string;
}

const BATCH = 64;

/** The lane's own store, pass and recall. The writer is scripted unless a real one is given, and so is the embedder. */
export function evalLab(t: After, o: { embed?: Embed; stream?: ModelClient['stream'] } = {}): EvalLab {
  const lab = captureLab(t as TestContext, o.stream === undefined ? {} : { stream: o.stream }) as EvalLab;
  const made = new Map<string, Int8Array>();
  const { embed } = o;
  const vectorsOf = async (texts: string[]): Promise<Int8Array[]> => {
    if (embed === undefined) return texts.map((x) => lab.embedder.of(x));
    const out: Int8Array[] = [];
    for (let i = 0; i < texts.length; i += BATCH) out.push(...(await embed(texts.slice(i, i + BATCH))));
    return out;
  };
  lab.embedder.answer = (texts) => Promise.resolve(texts.map((x) => made.get(x) ?? lab.embedder.of(x)));
  lab.known = [];
  const began = new Map<string, string>();
  const recall = new TurnRecall({
    ...{ clock: lab.clock, log: () => lab.log, store: () => lab.store, ledger: lab.ledger },
    ...{ capture: () => lab.capture, retriever: lab.retriever, embedder: () => lab.embedder },
    contextOf(runId) {
      const run = lab.store.readTx((r) =>
        r.prepare('SELECT bot, space, thread_id FROM runs WHERE id = ?').get([runId]),
      );
      const [bot, space, threadId] = [run?.['bot'], run?.['space'], run?.['thread_id']].map(String);
      return contextOf({ bot: bot ?? '', space: space ?? '', threadId: threadId ?? '' });
    },
    prefixOf: (blob) => Promise.resolve({ system: [{ text: began.get(blob) ?? '' }] } as unknown as Prefix),
  });
  // Whatever a good writer names is over, where the owner says something else of it.
  lab.settles = (_, words) => isOver(words);
  lab.writer = (words, request) =>
    lab.known
      .filter((k) => (k.by === 'assistant' ? request : words).includes(k.say))
      .map((k) => found(k, request));
  Object.assign(lab, {
    fill(rows: number, seed: number) {
      lab.store.tx((tx) => fill(tx, lab, rows, seed));
    },
    async embedNew() {
      const { model } = lab.embedder;
      for (const what of ['facts', 'chunks'] as const)
        for (let before = Number.MAX_SAFE_INTEGER; ;) {
          const rows = lab.store.readTx((r) => missingFrom(r, what, before, model));
          if (rows.length === 0) break;
          const vectors = await vectorsOf(rows.map((r) => r.text));
          lab.store.tx((tx) => {
            const put = tx.prepare('INSERT INTO vectors (item, model, v, created_at) VALUES (?, ?, ?, 1)');
            for (const [i, r] of rows.entries()) {
              const v = vectors[i] as Int8Array;
              put.run([r.id, model, new Uint8Array(v.buffer, v.byteOffset, v.byteLength)]);
            }
          });
          before = rows.at(-1)?.n ?? 0;
        }
      lab.vectors.drop();
      await settled(lab.clock, lab.vectors.load(model));
    },
    async ready(texts: string[]) {
      const vectors = await vectorsOf(texts);
      for (const [i, x] of texts.entries()) made.set(x, vectors[i] as Int8Array);
    },
    ask(text: string, a: Partial<AskOptions>) {
      const { bot = 'primary', space = 'work', threadId = 'thr_new', own = 'clean' } = a;
      const q: RecallQuery = {
        ...{ text, limit: a.limit ?? 10, maxTokens: 900, purpose: a.purpose ?? 'auto' },
        ctx: contextOf({ bot, space, threadId }),
        ...(a.previous === undefined ? {} : { previous: a.previous }),
        ...(a.onBehalfOf === undefined ? {} : { onBehalfOf: a.onBehalfOf }),
        ...(own === null ? {} : { ownWords: { text, untrusted: own === 'untrusted' } }),
      };
      return settled(
        lab.clock,
        lab.retriever.find(q, { threads: [threadId], before: Number.MAX_SAFE_INTEGER }),
      );
    },
    session(threadId: string, words: string) {
      const id = `ses_of_${threadId}`;
      began.set(id, words);
      lab.store.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at, labels, created_at)
             VALUES (?, ?, 1, 'new', ?, ?, ?, ?, ?)`,
          )
          .run([...[id, threadId, id, id, lab.clock.now()], ...[JSON.stringify(NO_LABELS), lab.clock.now()]]),
      );
    },
    async turn(threadId: string, text: string) {
      const { runId } = lab.sent(threadId, text);
      const input = [{ role: 'user' as const, parts: [part('owner', { type: 'text', text }, NO_LABELS)] }];
      return (await settled(lab.clock, recall.give({ runId, input }))).recall;
    },
    mayRead: (ids: string[], ctx: SpaceContext, onBehalfOf?: string) =>
      lab.store.readTx((r) =>
        lab.retriever.itemsOf(r, { ctx, ...(onBehalfOf === undefined ? {} : { onBehalfOf }) }, ids),
      ),
    inForce: (where = '1') => lab.facts(`valid_to IS NULL AND (${where})`),
    forget(ids: string[]) {
      lab.store.tx((tx) =>
        putTombstone(tx, {
          ...{ id: lab.newId('tmb'), kind: 'fact', reason: '', mode: 'suppress', at: lab.clock.now() },
          match: matchOf(tx, ids),
        }),
      );
    },
  });
  return lab;
}

/** What a good writer answers for a thing, with the stored row that it is about when one is shown. */
function found(k: Told, request: string): ReturnType<typeof item> {
  const rows = [...request.matchAll(/^\[(\w+)\] \w+ \| (.*?) \| (.*?) \| (.*)$/gm)];
  const known = predicateOf(k.predicate);
  const row = rows.find(
    ([, , subject = '', predicate = '']) =>
      plain(subject) === plain(k.subject) &&
      (predicate === slug(k.predicate) ||
        (known !== undefined && predicate.split('/')[0] === known.slug && !known.many)),
  );
  const entry = item({
    ...{
      kind: k.kind ?? 'fact',
      by: k.by ?? 'owner',
      about: k.about ?? 'person',
      subject: k.subject,
      predicate: k.predicate,
    },
    ...{ value: k.value, reason: k.reason ?? null, due: k.due ?? null, stance: k.stance ?? 'affirmed' },
    ...{ sensitive: k.sensitive ?? false, updates: row?.[1] ?? null, span: k.span ?? k.value },
    ...{ who: k.who ?? null },
  });
  const care = entry['care'];
  if (care !== null && typeof care === 'object' && !Array.isArray(care)) {
    if (k.whose !== undefined) care['whose'] = k.whose;
    if (k.schedule !== undefined) care['schedule'] = k.schedule;
  }
  return entry;
}

type Tx = Parameters<Parameters<CaptureLab['store']['tx']>[0]>[0];
/** The half life of `evals/memory-bakeoff/world.ts`: people with the names of this world do not occur in it. */
function fill(tx: Tx, lab: CaptureLab, rows: number, seed: number): void {
  const fact = tx.prepare(
    `INSERT OR IGNORE INTO facts (id, kind, scope, space, subject, predicate, value, valid_from, origin, labels,
       sensitivity, known_by, unsure, confidence, search_terms, created_at)
     VALUES (?, 'fact', ?, ?, ?, ?, ?, ?, 'owner', ?, 'normal', 'rule', 0, 0.9, '', ?)`,
  );
  const chunk = tx.prepare(
    `INSERT INTO chunks (id, kind, scope, space, path, heading, text, origin, labels, file_sha, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'agent', ?, 'x', ?)`,
  );
  for (const [n, i] of buildWorld(rows, seed).items.entries()) {
    if (i.validTo !== '') continue;
    const space = i.scope === 'owner' ? null : i.scope.includes('work') ? 'work' : 'personal';
    const labels = JSON.stringify({ ...NO_LABELS, spaces: space === null ? [] : [space] });
    const at = Date.parse(i.at);
    if (i.kind === 'fact')
      fact.run([lab.newId('fct'), i.scope, space, i.subject, i.predicate, i.text, at, labels, at]);
    else
      chunk.run([
        ...[
          lab.newId('chk'),
          i.kind === 'journal' ? 'journal' : 'note',
          i.scope === 'owner' ? 'space:work' : i.scope,
        ],
        ...[space ?? 'work', `filler/${n}.md`, i.heading, i.text, labels, at],
      ]);
  }
}
