import type { TestContext } from 'node:test';
import type { JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { amountsIn, besideAmounts } from '../../src/memory/predicates.ts';
import { Capture, type OwnerWords, type Teaching } from '../../src/memory/pass/capture.ts';
import { REPLACE, question } from '../../src/memory/pass/apply.ts';
import type { AnswerSink } from '../../src/memory/pass/on-cards.ts';
import { matchOf, putTombstone } from '../../src/memory/tombstones.ts';
import type { Tx } from '../../src/store/index.ts';
import type { Fact } from '../../src/memory/types.ts';
import type { ModelClient, ModelRef, ModelRequest } from '../../src/models/types.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { secondReading } from './care-readings.ts';
import { type RecallLab, recallLab } from './memory-lab.ts';
import { DEVICE, NO_LABELS, typed } from './temp-store.ts';

// The short form used by fixtures that give just the predicate and the value.
function fields(i: JsonObject): JsonObject | null {
  const [kind = '', key] = (typeof i['predicate'] === 'string' ? i['predicate'] : '').split('/');
  if (!['medication', 'allergic_to', 'condition'].includes(kind)) return null;
  const value = typeof i['value'] === 'string' ? i['value'] : '';
  const amount = amountsIn(value)[0] ?? '';
  const name = key ?? (amount === '' ? value : besideAmounts(value));
  const schedule = value
    .replace(amount, '')
    .replace(name, '')
    .replace(/^[, ]+/, '')
    .trim();
  const is =
    i['stance'] === 'denied'
      ? 'stops'
      : i['stance'] === 'guessed'
        ? 'maybe'
        : i['stance'] === 'past'
          ? 'past'
          : 'now';
  return {
    kind,
    whose: i['subject'] ?? 'owner',
    name,
    name_words: name,
    only: false,
    amount,
    schedule,
    is,
    how: 'all',
  };
}

/** One thing that the scripted writer finds, with what most of them have left out. */
export const item = (i: JsonObject): JsonObject => ({
  ...{ kind: 'fact', by: 'owner', about: 'person', subject: 'owner', predicate: 'note', reason: null },
  ...{
    care: fields(i),
    due: null,
    stance: 'affirmed',
    sensitive: false,
    who: null,
    updates: null,
    span: i['value'] ?? '',
    ...i,
  },
});

/** For `updates`: the row in force with this value, when the reading was shown one, as only then it can name it. */
export const row = (value: string): string => `row: ${value}`;
export const namedIn = (request: string, items: JsonObject[]): JsonObject[] =>
  items.map((i) => {
    const { updates } = i;
    const value = typeof updates === 'string' ? /^row: (.*)$/.exec(updates)?.[1] : undefined;
    if (value === undefined) return i;
    const shown = [...request.matchAll(/^\[(\w+)\] \w+ \| .*? \| .*? \| (.*)$/gm)];
    return { ...i, updates: shown.find((x) => x[2] === value)?.[1] ?? null };
  });

/** What the model says when it is asked whether the owner's words end a row; without a word of it: "not_said". */
export type Settles = (
  note: { subject: string; value: string; line: string },
  words: string,
) => JsonObject | Error;
export const isOver = (quote: string): JsonObject => ({ answer: 'settled', from: null, quote });
/** Its whole answer to such a request, or null for any other request. */
export function settledIn(request: string, settles: Settles): JsonObject | Error | null {
  const words = /<new_words>\n([\s\S]*)\n<\/new_words>/.exec(request)?.[1];
  if (words === undefined) return null;
  const notes = [...request.matchAll(/^(\d+)\. (.*?) \| .*? \| (.*) \| said on .*$/gm)];
  const rows: JsonObject[] = [];
  for (const [line, n, subject = '', value = ''] of notes) {
    const said = settles({ subject, value, line }, words);
    if (said instanceof Error) return said;
    rows.push({ n: Number(n), from: null, ...said });
  }
  return { rows };
}
export const NOT_SAID: Settles = (_, words) => ({ answer: 'not_said', quote: words.slice(0, 20) });

/** The owner asks that something be forgotten: `what` stands in their words. */
export const forget = (what: string, updates: string | null = null): JsonObject =>
  item({ stance: 'forget', value: '', updates, span: what });

interface Card {
  id: string;
  kind: string;
  state: string;
  body: JsonObject;
}
export interface CaptureLab extends RecallLab {
  capture: Capture;
  /** What the writer is asked: the whole text of each request. */
  requests: string[];
  /** What it answers: items, words that are no items, or an error. */
  judge?: (said: string, request: string) => JsonObject[] | null;
  judgments: string[];
  writer: (said: string, request: string) => JsonObject[] | string | Error;
  /** What it answers when it is asked whether something known is over, and those requests. */
  settles: Settles;
  overs: string[];
  /** The model that is asked for; an empty list when no provider may see it. */
  chain: ModelRef[];
  why: (string | null)[];
  taught: Teaching[];
  heard: OwnerWords[];
  forgotten: string[][];
  /** Whoever keeps which answers on cards the other bots may know. */
  onCards: AnswerSink | null;
  sharedKinds: Set<string>;
  /** The places of messages that another part has taken. */
  taken: Map<string, { start: number; end: number }[]>;
  /** The messages in which the owner named who is to answer them. */
  named: Set<string>;
  chat(o?: { bot?: string; space?: string; labels?: Partial<Labels>; privateTo?: string }): string;
  /** The owner sends it, the run ends, and what is behind the answer has been done. */
  say(threadId: string, text: string | MessageBlock[]): Promise<{ messageId: string; runId: string }>;
  /** The same up to the end of the run. */
  sent(threadId: string, text: string | MessageBlock[]): { messageId: string; runId: string };
  answers(threadId: string, text: string): string;
  /** The questions to the owner, and the lines that only tell them something. */
  cards(): Card[];
  notices(): Card[];
  tap(cardId: string, answer: string): Promise<void>;
  again(): Capture;
}

/** A card of an earlier version: it asked before what the owner said after outside text took the place of a value. */
export function asksToReplace(s: CaptureLab, threadId: string, there: Fact, value: string): string {
  const { messageId } = s.sent(threadId, `It is ${value} now`);
  const { kind, scope, space, subject, predicate, sensitive, knownTo, knownBy } = there;
  const fact = {
    ...{ kind, scope, space, subject, predicate, sensitive, knownTo, knownBy, value, unsure: false },
    ...{ validFrom: s.clock.now(), origin: 'owner' as const, labels: NO_LABELS, source: messageId },
    ...{ beside: [there.id], instead: there.id },
  };
  const prompt = `I know of "${there.value}". Replace it with "${value}"?`;
  const g = { threadId, labels: NO_LABELS };
  return s.store.tx((t) =>
    question(t, s.ledger, g, prompt, [REPLACE, 'Leave it'], { do: 'replace', fact, messageId }),
  );
}

/** The pass over the real store, with a writer that a test scripts, or with a real one in its place. */
export function captureLab(t: TestContext, o: { stream?: ModelClient['stream'] } = {}): CaptureLab {
  const s = recallLab(t) as CaptureLab;
  const redactor = new PatternRedactor();
  let sent = 0;
  Object.assign(s, {
    ...{
      judgments: [],
      overs: [],
      settles: NOT_SAID,
      requests: [],
      writer: () => [],
      chain: [{ provider: 'fake', model: 'background' }],
      why: [],
    },
    ...{
      taught: [],
      heard: [],
      forgotten: [],
      onCards: null,
      sharedKinds: new Set(),
      taken: new Map(),
      named: new Set(),
    },
  });
  const client = {
    catalogue: () => Promise.resolve([]),
    async *stream(req: ModelRequest, signal: AbortSignal) {
      await Promise.resolve();
      if (o.stream !== undefined) {
        yield* o.stream(req, signal);
        return;
      }
      const text = req.messages
        .flatMap((m) => m.content.map((c) => (c.type === 'text' ? c.text : '')))
        .join();
      const over = settledIn(text, s.settles);
      if (over instanceof Error) throw over;
      if (over !== null) {
        s.overs.push(text);
        yield { type: 'text' as const, index: 0, text: JSON.stringify(over), done: true };
        yield {
          type: 'stop' as const,
          ref: s.chain[0] ?? { provider: '', model: '' },
          reason: 'end' as const,
        };
        return;
      }
      const judge =
        req.output?.['properties'] !== undefined &&
        Object.hasOwn(req.output['properties'] as JsonObject, 'statements');
      (judge ? s.judgments : s.requests).push(text);
      const said = /<owner_said>\n([\s\S]*)\n<\/owner_said>/.exec(text)?.[1] ?? '';
      const answer = judge ? ((s.judge ?? secondReading)(said, text) ?? '') : s.writer(said, text);
      if (answer instanceof Error) throw answer;
      const words =
        typeof answer === 'string'
          ? answer
          : JSON.stringify(judge ? { statements: answer } : { items: namedIn(text, answer) });
      const ref = s.chain[0] ?? { provider: '', model: '' };
      yield { type: 'text' as const, index: 0, text: words, done: true };
      yield { type: 'stop' as const, ref, reason: 'end' as const };
    },
  };
  const quiet = {
    reserve: () => ({ ok: true as const, id: 'res_1' }),
    settle: () => undefined,
    ratio: () => null,
  };
  const forgetIn = (tx: Tx, refs: string[]): void => {
    putTombstone(tx, {
      ...{ id: s.newId('tmb'), kind: 'fact', reason: '', mode: 'suppress', at: s.clock.now() },
      match: matchOf(tx, refs),
    });
    s.forgotten.push(refs);
  };
  s.again = () =>
    new Capture({
      ...{ clock: s.clock, log: () => s.log, store: () => s.store, ledger: s.ledger },
      stems: s.retriever.stems,
      ask: {
        ...{ clock: s.clock, redactor: () => redactor, client: () => client, allowed: () => (c) => c },
        budget: () => ({ ...quiet, quiet: () => quiet, report: () => Promise.reject(new Error()) }) as never,
        chain: () => Promise.resolve(s.chain),
      },
      sinks: {
        teaching: (_, m) => void s.taught.push(m),
        ownerWords: (_, m) => void s.heard.push(m),
        elsewhere: (_, messageId) => s.taken.get(messageId) ?? [],
        answers: {
          due: (r, threadId) => s.onCards?.due(r, threadId) ?? [],
          read: (tx, answers, everyday) => s.onCards?.read(tx, answers, everyday),
        },
        promises: null,
      },
      shared: (space, predicate) => s.sharedKinds.has(`${space}/${predicate}`),
      forgetIn,
      forget: (refs) => {
        s.store.tx((tx) => forgetIn(tx, refs));
        return Promise.resolve();
      },
      note: () => undefined,
      isNamed: (_, messageId) => s.named.has(messageId),
      unread: (why) => void s.why.push(why),
    });
  s.capture = s.again();
  s.chat = ({ bot = 'one', space = 'work', labels = {}, privateTo } = {}) => {
    const id = s.newId('thr');
    s.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
           VALUES (?, ?, ?, 'A thread', 1, ?, '[]', ?, ?)`,
        )
        .run([
          ...[id, bot, space, JSON.stringify({ ...NO_LABELS, ...labels }), privateTo ?? null],
          s.clock.now(),
        ]),
    );
    return id;
  };
  s.sent = (threadId, text) => {
    const blocks = typeof text === 'string' ? typed(text) : text;
    const about = { deviceId: DEVICE, clientOpId: `op-${++sent}`, threadId, blocks };
    const { messageId, runId } = s.store.tx((tx) => tx.acceptOwnerMessage(about));
    s.clock.set(1);
    s.store.tx((tx) => {
      tx.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId, messageId]);
      tx.prepare("UPDATE runs SET state = 'succeeded', ended_at = ? WHERE id = ?").run([
        ...[s.clock.now(), runId],
      ]);
    });
    s.clock.set(1);
    return { messageId, runId };
  };
  s.say = async (threadId, text) => {
    const m = s.sent(threadId, text);
    await s.capture.run(m.runId);
    s.clock.set(1);
    return m;
  };
  s.answers = (threadId, text) => {
    const id = s.newId('msg');
    s.clock.set(1);
    s.store.tx((tx) =>
      tx.putMessage({
        ...{ id, threadId, role: 'bot', source: 'bot', origin: 'agent' },
        blocks: [{ type: 'text', text }],
      }),
    );
    s.clock.set(1);
    return id;
  };
  const cards = (where: string): Card[] =>
    s.store.readTx((r) =>
      r
        .prepare(`SELECT id, kind, state, body FROM cards WHERE ${where} ORDER BY id`)
        .all()
        .map((c) => ({
          ...{ id: String(c['id']), kind: String(c['kind']), state: String(c['state']) },
          body: JSON.parse(String(c['body'])) as JsonObject,
        })),
    );
  s.cards = () => cards("kind != 'notice'");
  s.notices = () => cards("kind = 'notice'");
  s.tap = async (cardId, answer) => {
    const card = s.cards().find((c) => c.id === cardId);
    s.store.tx((tx) =>
      tx.updateCard(cardId, {
        state: 'resolved',
        body: { ...card?.body, answer } as never,
        resolvedBy: DEVICE,
      }),
    );
    await s.capture.answered(cardId);
  };
  return s;
}
