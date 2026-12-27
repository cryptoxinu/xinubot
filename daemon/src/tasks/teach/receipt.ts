import type { InputType, TaskInput, TaskJson, TaskSource } from '../schema/types.ts';
import { isInOrder } from '../rules/order.ts';
import { voiced } from './voice.ts';

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
export const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;

const PLACED = /\s(?:at|on|from|in|with|via|through|bei|auf|en|chez|sur)\s/iu;
/** Words for a thing and no name, so that a capital which only opens a sentence of the owner is not kept inside one. */
const THINGS = new Set(
  `a an the my your our award awards fare fares seat seats flight flights car cars rental rentals hotel hotels room rooms
  train trains price prices cost costs rate rates deal deals ticket tickets point points offer offers invoice invoices
  mail mails news weather menu menus table tables`.split(/\s+/),
);
const inside = (label: string): string => {
  const [first = '', next = ''] = label.split(' ');
  const isThing = THINGS.has(first.toLowerCase()) && !/^\p{Lu}/u.test(next);
  return isThing ? first.toLowerCase() + label.slice(first.length) : label;
};
/** "Cars at Rondo with my company codes": the owner's own words for it, also before the vault has a code. */
const OWN_CODES = /(?<!\p{L})(?:with|using|use) (?:my|our) (?:\p{L}+ ){0,2}codes?(?!\p{L})/iu;
const nameOf = (label: string): string => ` ${label}`.split(PLACED).at(-1)?.trim() ?? label;

/** "Cars at Rondo", "Kestrel", "Wayline": names alone go with what stands before them. */
function sourceWords(task: TaskJson): string {
  const withCodes = task.steps.filter((s) => OWN_CODES.test(s.text));
  const hasCodes = (s: TaskSource): boolean =>
    (s.items ?? []).length > 0 ||
    withCodes.some((x) => x.source === s.id || x.text.includes(nameOf(flat(s.label))));
  const groups: { labels: string[]; codes: boolean }[] = [];
  for (const s of task.sources) {
    const label = inside(flat(voiced(s.label)));
    const last = groups.at(-1);
    if (last !== undefined && !PLACED.test(` ${label} `)) {
      last.labels.push(label);
      last.codes ||= hasCodes(s);
    } else groups.push({ labels: [label], codes: hasCodes(s) });
  }
  // The longest part of the sentence stands at its end, unless the order is the owner's own.
  const told = isInOrder(task) ? groups : groups.toSorted((a, b) => rank(a.labels) - rank(b.labels));
  const words = told.map((g) => `${listed(g.labels)}${g.codes ? ' with your codes' : ''}`);
  return words.length === 2 ? listed(words) : words.join(', ');
}
const rank = (labels: readonly string[]): number => (labels.length > 1 ? 1 : 0);
const RESULT: Readonly<Record<TaskJson['result']['form'], string>> = {
  ...{
    comparison: 'then one pick',
    table: 'then one table',
    text: 'then a short answer',
    file: 'then one file',
  },
};
const NAMES: Readonly<Record<InputType, string>> = {
  ...{ place: 'a place', airport: 'an airport', date: 'a date', days: 'dates', number: 'a number' },
  ...{ money: 'an amount', person: 'a name', choice: 'a choice', text: 'a few words' },
};
/** What it is called where the owner is asked for it. */
export function inputWords(i: TaskInput): string {
  if (i.type === 'choice' && i.choices !== undefined && i.choices.length > 0)
    return listed(i.choices).replace(/ and (?=[^ ]+$)/u, ' or ');
  const name = i.name.replaceAll(/[-_]/g, ' ');
  if (['place', 'days', 'date', 'airport'].includes(i.type) && !/ /.test(name)) return NAMES[i.type];
  return /^(?:a|an|the|your)\s/iu.test(name) || /s$/u.test(name)
    ? name
    : `${/^[aeiou]/iu.test(name) ? 'an' : 'a'} ${name}`;
}

/** What a task does, in one line: "award seats at Larkwing, fares on Farefinch, then one pick". */
export function doesLine(task: TaskJson): string {
  const sources = sourceWords(task);
  if (sources !== '') return `${sources}, ${RESULT[task.result.form]}`;
  const [first, ...more] = task.steps;
  if (first === undefined) return RESULT[task.result.form].replace(/^then /, '');
  const words = flat(voiced(first.text))
    .replace(/[.,;:]+$/u, '')
    .replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase());
  return more.length === 0
    ? words
    : `${words} and ${more.length} more ${more.length === 1 ? 'step' : 'steps'}`;
}

/** The short answer that is the receipt. Code makes it from the task, and no model writes a word of it (R-371, point 6). */
export function learntLine(task: TaskJson): string {
  const needs = [...new Set(task.inputs.filter((i) => i.required && i.assume === undefined).map(inputWords))];
  return `Learnt as **${task.title}**: ${doesLine(task)}.${needs.length === 0 ? '' : ` Give me ${listed(needs)}.`}`;
}
