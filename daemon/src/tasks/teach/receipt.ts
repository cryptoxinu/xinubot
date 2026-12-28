import type { InputType, TaskInput, TaskJson, TaskSource } from '../schema/types.ts';
import { isInOrder } from '../rules/order.ts';
import type { Codes } from './codes.ts';
import type { Doubted } from './proposal.ts';
import { voiced } from './voice.ts';
import { placeNamed, together } from './words.ts';

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
export const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;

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

/** Of places that stand together, which of them have a code: all, or these by their names. */
function codeWords(sources: readonly TaskSource[], { has }: Codes): string {
  const coded = sources.filter((s) => has.has(s.id));
  if (coded.length === 0) return '';
  if (coded.length === sources.length) return ' with your codes';
  return ` (with your ${coded.length > 1 ? 'codes' : 'code'} at ${listed(coded.map((s) => placeNamed(flat(voiced(s.label)))))})`;
}
function sourceWords(task: TaskJson, codes: Codes): string {
  const groups = together(task.sources).map((of) => ({
    ...{ of, labels: of.map((x) => inside(flat(voiced(x.label)))) },
  }));
  // The longest part of the sentence stands at its end, unless the order is the owner's own.
  const told = isInOrder(task) ? groups : groups.toSorted((a, b) => rank(a.labels) - rank(b.labels));
  const words = told.map((g) => `${listed(g.labels)}${codeWords(g.of, codes)}`);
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
export function doesLine(task: TaskJson, codes: Codes): string {
  const sources = sourceWords(task, codes);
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
export function learntLine(task: TaskJson, codes: Codes): string {
  const needs = [...new Set(task.inputs.filter((i) => i.required && i.assume === undefined).map(inputWords))];
  return `Learnt as **${task.title}**: ${doesLine(task, codes)}.${needs.length === 0 ? '' : ` Give me ${listed(needs)}.`}`;
}

/** What the owner wants done with a code and the vault has none for: said once, with the way there. */
export function doubtedCodes({ wanted }: Codes): Doubted[] {
  if (wanted.length === 0) return [];
  const at = listed(wanted.map((s) => placeNamed(flat(voiced(s.label)))));
  return [{ what: `I have no code of yours for ${at} yet.`, isLine: true, isVault: true }];
}
