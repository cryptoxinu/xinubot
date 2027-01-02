import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import type { Claim } from './claims.ts';
import { cutTo } from './exemplars.ts';
import { habitWords } from './habits.ts';
import { nameOfLanguage } from './language.ts';
import type { Exemplar, LintFailure, Recipient, Task, Voice } from './types.ts';

const RULES = readFileSync(join(import.meta.dirname, 'writing.md'), 'utf8').trim();
/** Words of each of the owner's own last messages. */
export const MOST_OWN_LAST = 150;

/** Quoted text cannot end its own marks, nor begin one of ours. */
const quoted = (text: string): string =>
  text.replace(/<(?=\/?\s*(?:voice|habits|corrections|example|own_last|corrected|thread)\b)/gi, '(');
const tag = (name: string, body: string, about = ''): string =>
  `<${name}${about}>\n${quoted(body)}\n</${name}>`;

/**
 * What every draft of one voice, task, audience and language has in common, so that a provider keeps it: the rules, the
 * card, its habits in words, the corrections that the owner accepted, and the exemplars. Lists of banned phrases are
 * never in it, as a phrase to avoid is a phrase to use.
 */
export function prefixOf(voice: Voice, exemplars: readonly Exemplar[]): string {
  return [
    RULES,
    tag('voice', voice.body),
    tag('habits', habitWords(voice.features)),
    ...(voice.corrections === '' ? [] : [tag('corrections', voice.corrections)]),
    ...exemplars.map((e) => tag('example', e.text, ` task="${e.task}" audience="${e.audience ?? 'any'}"`)),
  ].join('\n');
}

export interface Request {
  now: string;
  channel: string;
  task: Task;
  to: readonly Recipient[];
  language: string;
  /** 'write' for a message that needs one of its own. */
  subject: { kind: 'write' } | { kind: 'kept'; text: string } | null;
  length: number;
  /** Or the very words with which the last message began and ended, '' for none, where that message is not shown. */
  ends: 'body_only' | 'as_own_last' | 'as_examples' | 'in_language' | { opens: string; closes: string };
  /** Who signs, where the model writes the end itself. */
  owner: string | null;
  /** The owner writes to these people without capitals, whatever the card says. */
  small?: boolean;
  brief: string;
  points: readonly string[];
  approved: readonly Claim[];
  verbatim: readonly string[];
  ownLast: readonly string[];
  /** The owner's last corrections, one line each. */
  corrected: readonly string[];
  thread: string | null;
}

const ENDS: Readonly<Record<Extract<Request['ends'], string>, string>> = {
  body_only: 'Write the body only. Greeting and sign-off are added.',
  as_own_last: 'As OWN LAST.',
  as_examples: 'No greeting and no sign-off unless EXAMPLES show one.',
  // The forms of the card are English.
  in_language:
    'Greet the reader and sign off as is usual in LANGUAGE, and as near or as far as HABITS are. No forms of HABITS or EXAMPLES in another language.',
};
function endsOf(e: Request['ends']): string {
  if (typeof e === 'string') return ENDS[e];
  const said = (words: string): string =>
    `"${quoted(
      words
        .trim()
        .replace(/\s*\n\s*/g, ' / ')
        .replaceAll('"', "'"),
    )}"`;
  return [
    e.opens === '' ? 'No greeting.' : `Begin with ${said(e.opens)}.`,
    e.closes === '' ? 'No sign-off.' : `End with ${said(e.closes)}.`,
  ].join(' ');
}
const CORRECTED =
  'How the owner changed your last drafts in this voice. Write this one so that it needs no such change. Their facts, names and figures belong to those messages and never to this one.';

export const TITLE =
  /^(?:mr|mrs|ms|miss|dr|prof|professor|herr|frau|madame|monsieur|señora?)\.?\s+(?=\p{L})/iu;
/** What a greeting calls somebody: the first name, or the title and the last one where the owner knows them by that. */
export function firstName(name: string | undefined): string | null {
  const whole = name?.trim() ?? '';
  const title = TITLE.exec(whole)?.[0].trim();
  const names = whole.slice(title?.length ?? 0).match(/\p{L}[\p{L}'’-]*/gu) ?? [];
  if (title === undefined) return /^\p{L}/u.test(whole) ? (names[0] ?? null) : null;
  return `${title} ${names.at(-1) ?? ''}`;
}
const reader = (r: Recipient): string =>
  `${firstName(r.name) ?? 'name not known'} (${[r.audience?.replaceAll('_', ' ') ?? 'relation not known', ...(r.kind === 'to' ? [] : [r.kind])].join(', ')})`;
const numbered = (items: readonly string[]): string =>
  items.map((p, i) => `\n${i + 1}. ${quoted(p)}`).join('');

/** One line for each field, in the order of the plan, then what is quoted. */
export function requestOf(q: Request): string {
  const points = [
    ...q.points,
    ...q.approved.map(
      (c) => `${c.metric}, ${c.period}: ${c.value} ${c.unit}, as of ${c.asOf} (approved figure)`,
    ),
  ];
  return [
    `NOW ${q.now}`,
    `CHANNEL ${q.channel}`,
    `TASK ${q.task}`,
    // Everybody reads a post, also one that answers somebody.
    `TO ${q.channel === 'x' ? 'everybody, in public' : q.to.map(reader).join('; ')}`,
    ...(q.channel === 'x'
      ? ['POSTS one, or as many as the brief asks for, with a line --- between two']
      : []),
    `LANGUAGE ${nameOfLanguage(q.language)}`,
    ...(q.subject === null
      ? []
      : [
          `SUBJECT ${q.subject.kind === 'write' ? 'write one' : `${quoted(q.subject.text)} (not to be changed)`}`,
        ]),
    `LENGTH about ${q.length} words`,
    `OPEN-CLOSE ${endsOf(q.ends)}${q.ends === 'in_language' && q.owner !== null ? ` Sign as ${quoted(q.owner)}.` : ''}${q.small === true ? ' Sentences begin with a small letter, as there.' : ''}`,
    `BRIEF ${quoted(q.brief)}`,
    ...(points.length === 0 ? [] : [`POINTS${numbered(points)}`]),
    ...(q.verbatim.length === 0 ? [] : [`VERBATIM${numbered(q.verbatim)}`]),
    ...(q.ownLast.length === 0
      ? []
      : [tag('own_last', q.ownLast.map((t) => cutTo(t, MOST_OWN_LAST)).join('\n---\n'))]),
    ...(q.corrected.length === 0 ? [] : [tag('corrected', [CORRECTED, ...q.corrected].join('\n'))]),
    ...(q.thread === null ? [] : [tag('thread', q.thread)]),
  ].join('\n');
}

/** Asks once more, behind the same request. */
export const revisionOf = (draft: string, failures: readonly LintFailure[]): string =>
  [
    `DRAFT ${draft}`,
    `FIX${failures.map((f) => `\n${f.rule}: "${f.found.replaceAll('\n', ' / ')}": ${f.want}`).join('')}`,
    'Change only what fixes these. Keep every fact, name, number and the order of the points. For a fact that is not in the sources, remove it or move it to "missing".',
  ].join('\n');

export const schemaOf = (withSubject: boolean): JsonObject => ({
  type: 'object',
  properties: {
    ...(withSubject ? { subject: { type: 'string' } } : {}),
    ...{ text: { type: 'string' }, missing: { type: 'array', items: { type: 'string' } } },
  },
  required: [...(withSubject ? ['subject'] : []), 'text', 'missing'],
  additionalProperties: false,
});
