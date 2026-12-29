import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Budget } from '../../engine/types.ts';
import type { AllowedChain, ModelClient, ModelRef, ModelRequest, SystemBlock } from '../../models/types.ts';
import type { Clock, Redactor } from '../../ports.ts';
import { BudgetGate } from '../../runtime/budget-gate.ts';
import { checked, contextPolicy } from '../../runtime/provider-check.ts';
import { unionLabels } from '../../store/tx.ts';
import { labelled } from '../retrieve/block.ts';
import { PREDICATES, shownKey } from '../predicates.ts';
import type { About } from '../place.ts';
import type { Fact } from '../types.ts';
import { ANSWERS, type CardAnswer, MORE_OUTPUT, ON_CARDS, answersText, everydayIn } from './on-cards.ts';

import { CARE, CARE_WORDS, type Care, careIn } from './care.ts';

export const includingRows = (labels: Labels, rows: readonly Fact[]): Labels =>
  rows.reduce((all, f) => unionLabels(all, labelled(f.labels, f.space, f.sensitive)), labels);

const MOST_OUTPUT = 700;
const MOST_MS = 60_000;
/** The end of what the bot had said, where its question stands. */
const PREVIOUS = 2_000;
/** What one request holds of the owner's words. */
export const MOST_WORDS = 12_000;
/** The owner's words as they are sent: where other hands wrote stand spaces, which are no words. */
export const asSent = (words: string): string =>
  words.replace(/[^\S\n]{8,}/gu, ' ').replace(/(?:[^\S\n]*\n){4,}/gu, '\n\n\n');
/** The words in pieces that one request holds each, cut behind a line, a sentence or a word. */
export function piecesOf(words: string): string[] {
  const pieces: string[] = [];
  let left = asSent(words);
  while (left.length > MOST_WORDS) {
    const most = left.slice(0, MOST_WORDS);
    const ends = [/\n(?=[^\n]*$)/u, /[.!?]\s(?!.*[.!?]\s)/su, /\s(?=\S*$)/u].map((e) => {
      const m = e.exec(most);
      return m === null ? 0 : m.index + m[0].length;
    });
    const end = ends.find((n) => n > MOST_WORDS / 2) ?? MOST_WORDS;
    pieces.push(left.slice(0, end));
    left = left.slice(end);
  }
  return [...pieces, left].filter((p, i) => i === 0 || p.trim() !== '');
}

export type Stance = 'affirmed' | 'guessed' | 'asked' | 'past' | 'denied' | 'done' | 'forget';
/** Who shall know it, when the owner says so. */
export type Who = 'only_you' | 'everyone' | 'every_space';
export interface PassItem {
  kind: 'fact' | 'decision' | 'promise' | 'preference' | 'rule' | 'procedure';
  by: 'owner' | 'assistant';
  about?: About;
  subject: string;
  predicate: string;
  value: string;
  reason?: string;
  due?: string;
  stance: Stance;
  sensitive: boolean;
  who?: Who;
  updates?: string;
  span: string;
  care?: Care;
}

export interface Asked {
  runId: string;
  /** Names the request in what it cost. */
  key: string;
  bot: string;
  space: string;
  threadId: string;
  /** Of all that is sent. */
  labels: Labels;
  previous: string;
  /** With a line before each part that says its day, when they are of several days. At most `MOST_WORDS`. */
  words: string;
  today: string;
  shown: readonly Fact[];
  /** The talk is over, and all of it is read once more. */
  isEnd?: boolean;
  /** Read in the same request: whether the other bots may know them. */
  onCards?: readonly CardAnswer[];
}
export interface AskParts {
  clock: Clock;
  redactor: () => Redactor;
  client: () => ModelClient;
  allowed: () => AllowedChain;
  budget: () => Budget;
  chain: (of: { bot: string; threadId: string; space: string }) => Promise<ModelRef[]>;
}
/** `items`: null when no model answered as it should; `why` says so. `everyday`: of the answers on cards. */
export type Read = { items: PassItem[]; everyday: ReadonlySet<string> } | { items: null; why: string };

const text = { type: ['string', 'null'] };
const one = (...values: string[]): JsonObject => ({ type: 'string', enum: values });
const ITEM: JsonObject = {
  type: 'object',
  properties: {
    kind: one('fact', 'decision', 'promise', 'preference', 'rule', 'procedure'),
    by: one('owner', 'assistant'),
    about: one('person', 'bot', 'work'),
    ...{ subject: { type: 'string' }, predicate: { type: 'string' }, value: { type: 'string' } },
    ...{ reason: text, due: text },
    stance: one('affirmed', 'guessed', 'asked', 'past', 'denied', 'done', 'forget'),
    ...{ sensitive: { type: 'boolean' }, updates: text, span: { type: 'string' } },
    care: { anyOf: [CARE, { type: 'null' }] },
    who: { type: ['string', 'null'], enum: ['only_you', 'everyone', 'every_space', null] },
  },
  required: [
    ...['kind', 'by', 'about', 'subject', 'predicate', 'value', 'reason', 'due', 'stance', 'sensitive'],
    ...['who', 'updates', 'span', 'care'],
  ],
  additionalProperties: false,
};
const OUTPUT: JsonObject = {
  type: 'object',
  properties: { items: { type: 'array', items: ITEM } },
  required: ['items'],
  additionalProperties: false,
};
const WITH_ANSWERS: JsonObject = {
  type: 'object',
  properties: { items: { type: 'array', items: ITEM }, answers: ANSWERS },
  required: ['items', 'answers'],
  additionalProperties: false,
};
const SYSTEM = `${readFileSync(join(import.meta.dirname, 'prompt.md'), 'utf8').trim()}

${CARE_WORDS}

Known words for \`predicate\`: ${PREDICATES.map((p) => p.slug).join(', ')}.`;

/** Only when a talk is over: right after a turn nobody knows yet whether the owner was content. */
const AT_END = `This talk is over. Here \`procedure\` is also a job of several places or several steps that the owner had the
assistant do and that they are likely to want done the same way again. \`span\` is then the owner's words that asked for
it. A question, one look at one thing and a job that can only come once are none.`;

export const weekday = (day: string): string =>
  Temporal.PlainDate.from(day).toLocaleString('en', { weekday: 'long' });

/** Quoted text cannot end its own marks. */
export const marked = (name: string, body: string): string =>
  `<${name}>\n${body.replace(/<(?=\/?\s*(?:assistant_said|stored_rows|owner_said|stored_notes|new_words|card_answers))/gi, '(')}\n</${name}>`;

/** One request without tools for what is worth keeping. Its cost is quiet: nobody waits for it. */
export async function readTurn(p: AskParts, q: Asked, signal: AbortSignal): Promise<Read> {
  const { onCards = [] } = q;
  const rows = q.shown.map(
    (f) => `[${f.id}] ${f.kind} | ${f.subject} | ${shownKey(f.predicate)} | ${f.value}`,
  );
  const body = [
    ...(q.previous.trim() === '' ? [] : [marked('assistant_said', q.previous.slice(-PREVIOUS))]),
    ...(rows.length === 0 ? [] : [marked('stored_rows', rows.join('\n'))]),
    `Today is ${weekday(q.today)}, ${q.today}.`,
    marked('owner_said', q.words),
    ...(onCards.length === 0 ? [] : [marked('card_answers', answersText(onCards))]),
  ].join('\n\n');
  const system: SystemBlock[] = [
    { text: SYSTEM, cacheMark: true },
    ...(q.isEnd ? [{ text: AT_END }] : []),
    ...(onCards.length === 0 ? [] : [{ text: ON_CARDS }]),
  ];
  const how = onCards.length === 0 ? { output: OUTPUT } : { output: WITH_ANSWERS, more: MORE_OUTPUT };
  const read = await request(
    p,
    { ...q, labels: includingRows(q.labels, q.shown) },
    { system, body, ...how },
    signal,
  );
  if ('why' in read) return { items: null, why: read.why };
  const items = itemsIn(read.said);
  if (items === null) return { items: null, why: 'no_items' };
  const whole = parsed(read.said.slice(read.said.indexOf('{'), read.said.lastIndexOf('}') + 1));
  return { items, everyday: everydayIn(whole, onCards) };
}

/** What a model of the pass answers to one request, or why there is no answer. */
export async function request(
  p: AskParts,
  q: Pick<Asked, 'runId' | 'key' | 'bot' | 'space' | 'threadId' | 'labels'>,
  {
    system,
    body,
    output,
    more = 0,
  }: Pick<ModelRequest, 'system'> & { body: string; output: JsonObject; more?: number },
  signal: AbortSignal,
): Promise<{ said: string } | { why: string }> {
  const policy = contextPolicy(q.labels, q.space);
  const { chain, refusal } = checked(p.allowed(), await p.chain(q), policy);
  if (refusal !== null) return { why: refusal };
  const gate = new BudgetGate(p.budget().quiet());
  gate.step = { runId: q.runId, stepId: `memory:${q.key}` };
  const { text: content } = p.redactor().redact(body, 'provider', { thread: q.threadId });
  const stop = new AbortController();
  const timer = p.clock.setTimer(MOST_MS, () => stop.abort());
  let said = '';
  try {
    const answer = p.client().stream(
      {
        ...{ threadId: q.threadId, chain, policy, tools: [], maxOutputTokens: MOST_OUTPUT + more },
        ...{ cacheTtl: 'long', attempts: gate, system, output },
        messages: [{ role: 'user', content: [{ type: 'text', text: content }] }],
      },
      AbortSignal.any([signal, stop.signal]),
    );
    for await (const e of answer) {
      if (e.type === 'text') said += e.text;
      else if (e.type === 'error') return { why: e.code };
      else if (e.type === 'stop' && e.reason === 'refused') return { why: 'refused' };
    }
    return { said };
  } catch (e) {
    if (signal.aborted || stop.signal.aborted) return { why: 'timeout' };
    throw e;
  } finally {
    timer.cancel();
  }
}

/** The items of an answer, also of one that was cut in the middle: those that are whole count. */
export function itemsIn(said: string): PassItem[] | null {
  const start = said.indexOf('{');
  if (start < 0) return null;
  const whole = parsed(said.slice(start, said.lastIndexOf('}') + 1));
  if (isRecord(whole) && Array.isArray(whole['items'])) return whole['items'].flatMap(itemOf);
  const list = said.indexOf('[', Math.max(start, said.indexOf('"items"')));
  if (list < 0) return null;
  const found: PassItem[] = [];
  let [depth, from, quoted] = [0, 0, false];
  for (let i = list + 1; i < said.length; i++) {
    const c = said[i];
    if (c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === '{' && depth++ === 0) from = i;
    else if (c === '}' && --depth === 0) found.push(...itemOf(parsed(said.slice(from, i + 1))));
  }
  return found;
}
export function parsed(s: string): Json {
  try {
    return JSON.parse(s) as Json;
  } catch {
    return null;
  }
}
export const isRecord = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const KINDS = ['fact', 'decision', 'promise', 'preference', 'rule', 'procedure'];
const STANCES = ['affirmed', 'guessed', 'asked', 'past', 'denied', 'done', 'forget'];
const WHO = ['only_you', 'everyone', 'every_space'];

/** An answer is data of an unknown maker: what does not have the form of an item is none. */
function itemOf(v: Json): PassItem[] {
  if (!isRecord(v)) return [];
  const words = (k: string): string => {
    const s = v[k];
    return typeof s === 'string' ? s.trim() : '';
  };
  const care = careIn(v['care']);
  const { kind, stance, about, by, who } = v;
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return [];
  if (typeof stance !== 'string' || !STANCES.includes(stance)) return [];
  return [
    {
      ...{ kind: kind as PassItem['kind'], stance: stance as Stance, by: by === 'assistant' ? by : 'owner' },
      ...(about === 'person' || about === 'bot' || about === 'work' ? { about } : {}),
      ...{ subject: words('subject'), predicate: words('predicate'), value: words('value') },
      ...(words('reason') === '' ? {} : { reason: words('reason') }),
      ...(words('due') === '' ? {} : { due: words('due') }),
      ...(typeof who === 'string' && WHO.includes(who) ? { who: who as Who } : {}),
      ...(words('updates') === '' ? {} : { updates: words('updates') }),
      ...(care === null ? {} : { care }),
      // Without a clear no, it is.
      ...{ sensitive: v['sensitive'] !== false, span: words('span') },
    },
  ];
}
