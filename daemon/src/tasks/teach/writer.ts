import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Budget } from '../../engine/types.ts';
import type { AllowedChain, ModelClient, ModelRef } from '../../models/types.ts';
import type { Logger } from '../../log.ts';
import type { AskOnPlan } from '../../runtime/noticing.ts';
import type { Clock, Redactor } from '../../ports.ts';
import { INPUT_TYPES, type TaskJson } from '../schema/types.ts';
import { askOnce } from './one-call.ts';
import type { Proposal } from './proposal.ts';
import type { Said } from './said.ts';

/** The owner waits for the answer, which comes within five seconds with or without the model (rule 11 of the lane). */
export const WRITER_MS = 4_000;
const MOST_OUTPUT = 2_000;
const MOST_WORDS = 12_000;
const MOST_NAMES = 100;

export interface WriterParts {
  plan?: AskOnPlan | undefined;
  clock: Clock;
  log: () => Logger;
  redactor: () => Redactor;
  client: () => ModelClient;
  allowed: () => AllowedChain;
  budget: () => Pick<Budget, 'reserve' | 'settle' | 'ratio' | 'quiet'>;
  /** `id`: of a run that nobody waits for, which has fewer models than a talk. */
  chain: (of: { id?: string; bot: string; threadId: string; space: string }) => Promise<ModelRef[]>;
}
/** All that the writer sees (R-371, point 3). There is no field for anything that somebody else wrote. */
export interface Brief {
  runId: string;
  bot: string;
  space: string;
  threadId: string;
  said: readonly Said[];
  /** The task as it stands, when one is taught anew. */
  task: TaskJson | null;
  /** The words asked for work that is done already: the sites that it read, by the record of code. */
  did?: { places: readonly string[] };
  /** Names of tools and connections of the bot. */
  tools: readonly string[];
  /** Titles of items in the vault of this space. */
  items: readonly string[];
  /** Names in the list of sites. */
  sites: readonly string[];
  /** It has answered already, and these words of the owner stood nowhere in its answer. */
  missed?: readonly string[];
  /** Less than the whole time, where some of it is over. */
  ms?: number;
}

const text: JsonObject = { type: 'string' };
const maybe: JsonObject = { type: ['string', 'null'] };
const list = (items: JsonObject): JsonObject => ({ type: 'array', items });
const record = (properties: JsonObject): JsonObject => ({
  ...{ type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
});
const OUTPUT = record({
  ...{ title: text, when: text, exact: { type: 'boolean' } },
  inputs: list(
    record({
      ...{ name: text, type: { type: 'string', enum: [...INPUT_TYPES] }, required: { type: 'boolean' } },
      ...{ choices: list(text), assume: maybe },
    }),
  ),
  sources: list(record({ label: text, name: maybe, site: maybe })),
  steps: list(record({ words: text, source: maybe })),
  // The check as JSON in a text: the forms differ, and code reads it against its own list.
  rules: list(record({ words: text, check: maybe })),
  result: record({
    form: { type: 'string', enum: ['comparison', 'table', 'text', 'file'] },
    fields: list(text),
  }),
});
const SYSTEM = readFileSync(join(import.meta.dirname, 'teach-prompt.md'), 'utf8').trim();

const marked = (name: string, body: string): string =>
  `<${name}>\n${body.replace(/<(?=\/?\s*(?:owner_said|task|names|done|missed))/gi, '(')}\n</${name}>`;

/** The one request of a teaching: no tools, no conversation, and nothing that the owner did not say. */
export async function writeUp(p: WriterParts, b: Brief, signal: AbortSignal): Promise<Proposal | null> {
  // The words are the owner's own, whatever else the thread has read: none of that is in here.
  const labels: Labels = { private: false, privateSources: [], spaces: [b.space], untrusted: false };
  const names = [
    ...(b.tools.length === 0 ? [] : [`Tools and connections: ${b.tools.slice(0, MOST_NAMES).join(', ')}`]),
    ...(b.items.length === 0 ? [] : [`Items in the vault: ${b.items.slice(0, MOST_NAMES).join(', ')}`]),
    ...(b.sites.length === 0 ? [] : [`Known sites: ${b.sites.slice(0, MOST_NAMES).join(', ')}`]),
  ];
  const body = [
    ...(b.task === null ? [] : [marked('task', JSON.stringify(plainly(b.task)))]),
    ...(names.length === 0 ? [] : [marked('names', names.join('\n'))]),
    ...(b.did === undefined ? [] : [marked('done', readFor(b.did.places))]),
    marked(
      'owner_said',
      b.said
        .map((s) => s.words.trim())
        .join('\n\n')
        .slice(-MOST_WORDS),
    ),
    ...(b.missed === undefined ? [] : [marked('missed', b.missed.map((x) => `- ${x}`).join('\n'))]),
  ].join('\n\n');
  const { runId, bot, space, threadId } = b;
  const said = await askOnce(
    p,
    { runId, bot, space, threadId },
    { system: SYSTEM, body, output: OUTPUT, labels, maxOutputTokens: MOST_OUTPUT, ms: b.ms ?? WRITER_MS },
    signal,
  );
  return said === null ? null : proposalIn(said);
}
const readFor = (places: readonly string[]): string =>
  places.length === 0
    ? 'It is done. No site was read for it.'
    : `It is done. The sites that were read, in this order: ${places.map((x) => new URL(x).host).join(', ')}`;
/** Of the task as it stands, what the writer needs to know: its words, and no id. */
const plainly = (t: TaskJson): Json => ({
  ...{ title: t.title, when: t.when, sources: t.sources.map((s) => s.label) },
  ...{ steps: t.steps.map((s) => s.text), rules: t.rules.map((r) => r.words) },
  inputs: t.inputs.map((i) => i.name),
});

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const parsed = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
/** What an answer proposes. It is data of an unknown maker: what does not have the form is left out. */
export function proposalIn(answer: string): Proposal | null {
  const v = parsed(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1));
  if (!isRecord(v)) return null;
  const words = (x: unknown): string => (typeof x === 'string' ? x.trim() : '');
  const rows = (k: string): Record<string, unknown>[] => {
    const all = v[k];
    return Array.isArray(all) ? all.filter(isRecord) : [];
  };
  const texts = (x: unknown): string[] => (Array.isArray(x) ? x.map(words).filter((w) => w !== '') : []);
  const some = <K extends string>(k: K, x: unknown): Partial<Record<K, string>> =>
    words(x) === '' ? {} : ({ [k]: words(x) } as Record<K, string>);
  const result = isRecord(v['result']) ? v['result'] : {};
  return {
    ...{ title: words(v['title']), when: words(v['when']), exact: v['exact'] === true },
    inputs: rows('inputs').map((i) => ({
      ...{ name: words(i['name']), type: words(i['type']), required: i['required'] !== false },
      ...{ choices: texts(i['choices']), ...some('assume', i['assume']) },
    })),
    sources: rows('sources').map((s) => ({
      ...{ label: words(s['label']), ...some('name', s['name']), ...some('site', s['site']) },
    })),
    steps: rows('steps').map((s) => ({ words: words(s['words']), ...some('source', s['source']) })),
    rules: rows('rules').map((r) => {
      const check = typeof r['check'] === 'string' ? parsed(r['check']) : r['check'];
      return { words: words(r['words']), ...(isRecord(check) ? { check } : {}) };
    }),
    result: { form: words(result['form']), fields: texts(result['fields']) },
  };
}
/** Whether an answer holds enough to be better than what code makes by itself. */
export const isOfUse = (p: Proposal): boolean =>
  p.when !== '' && p.sources.length + p.steps.length + p.rules.length > 0;
