import type { SystemBook } from '@xinu/proto';
import { ownerZone, clockTime, dayOf } from '../engine/zone.ts';
import type { Reader } from '../engine/rows.ts';
import { whenWords } from '../scheduler/words.ts';
import type { BookPlan, Step, System } from './manifest.ts';
import type { StepResult } from './result.ts';

const ROWS_SHOWN = 30;

/** Text of a step or a site is shown as it is: it makes no link, no picture and no heading of its own. */
export const plain = (s: string): string =>
  s.replace(/[\\`*_[\]<>|~]/g, (c) => `\\${c}`).replace(/^(\s*)([#+-]|\d+\.)(?=\s)/gm, '$1\\$2');
const cell = (v: string | number): string => plain(String(v)).replace(/\s+/g, ' ');

export function bookLine(b: SystemBook): string {
  const own = `Play money: ${b.value} ${b.currency}, from ${b.start}.`;
  const { against } = b;
  return against === undefined
    ? own
    : `${own} The same money in ${plain(against.instrument)}: ${against.value}. Difference: ${against.difference}.`;
}

/** The last line of a page: when its step wrote it, and what it was made from. */
export function drawnLine(at: number, zone: string, hosts: readonly string[]): string {
  const day = Temporal.PlainDate.from(dayOf(at, zone).name).toLocaleString('en-GB', {
    ...{ day: 'numeric', month: 'long' },
  });
  return `Drawn ${day}, ${clockTime(at, zone)}${hosts.length === 0 ? '' : `, from ${hosts.join(', ')}`}.`;
}

/**
 * The card of a result. Code sets every line but the text and the table of the step: what met the sentence of the owner,
 * where the data are from and of when, the book beside doing nothing, and that nothing of it says what will be.
 */
export function cardText(o: {
  system: System;
  step: Step;
  r: StepResult;
  lines: readonly string[];
  /** Where its pages were read. */
  from: readonly string[];
  book?: SystemBook;
}): string {
  const { system, step, r, lines, book } = o;
  const { table, because = [] } = r;
  const told =
    step.tells === undefined || because.length === 0
      ? []
      : [
          `**Told you because:** ${plain(step.tells)} (${because.map((b) => `${plain(b.field)}: ${cell(b.value)}`).join('; ')})`,
        ];
  const from = o.from.length === 0 ? '' : `from ${[...new Set(o.from)].map(plain).join(', ')}`;
  const asOf = r.asOf === undefined ? '' : `As of ${plain(r.asOf)}`;
  const source = [asOf, from].filter((x) => x !== '').join(', ');
  const more = (table?.rows.length ?? 0) - ROWS_SHOWN;
  return [
    `**${plain(system.name)}**${r.text === undefined ? '' : `\n${plain(r.text)}`}`,
    ...told,
    ...(book === undefined ? [] : [bookLine(book)]),
    ...(lines.length === 0 ? [] : [lines.map(plain).join('\n')]),
    ...(table === undefined
      ? []
      : [
          [
            ...(table.title === undefined ? [] : [`**${plain(table.title)}**\n`]),
            `| ${table.columns.map(cell).join(' | ')} |`,
            `| ${table.columns.map(() => '---').join(' | ')} |`,
            ...table.rows.slice(0, ROWS_SHOWN).map((row) => `| ${row.map(cell).join(' | ')} |`),
            ...(more > 0 ? [`\n${more} more rows are kept.`] : []),
          ].join('\n'),
        ]),
    ...(source === '' ? [] : [`${source.charAt(0).toUpperCase()}${source.slice(1)}.`]),
    ...(book === undefined ? [] : [book.note]),
  ].join('\n\n');
}

const HOW: Readonly<Record<Step['delivery'], string>> = {
  none: 'keeps what it finds and tells nobody',
  inbox: 'puts its result into your inbox',
  push: 'sends you its result',
  brief: 'puts its result into your morning card',
};
const WAS: Readonly<Record<Step['delivery'], string>> = {
  none: 'kept what it found and told nobody',
  inbox: 'put its result into your inbox',
  push: 'sent you its result',
  brief: 'put its result into your morning card',
};
export function stepWhen(r: Reader, step: Step): string {
  const { trigger } = step;
  if (trigger.kind === 'form') return 'when you send its form';
  return trigger.kind === 'manual' ? 'when you start it' : whenWords(trigger, ownerZone(r), r);
}
export const stepWords = (r: Reader, step: Step): string =>
  `${plain(step.name)} runs ${stepWhen(r, step)} and ${HOW[step.delivery]}${step.tells === undefined ? '' : `, only when: ${plain(step.tells)}`}`;

/** One sentence for each step: when the owner will hear of it (rule 57). */
export const planWords = (r: Reader, { name, steps }: System): string =>
  `“${plain(name)}”: ${steps.map((s) => stepWords(r, s)).join('. ')}.`;
/** What another version of a system does otherwise, each change by itself. No signature is needed for these, so they are told. */
export function changeWords(r: Reader, was: System, now: System): string[] {
  const words: string[] = [];
  const old = new Map(was.steps.map((x) => [x.name, x]));
  for (const x of now.steps) {
    const before = old.get(x.name);
    if (before === undefined) {
      words.push(`new: ${stepWords(r, x)}`);
      continue;
    }
    const name = plain(x.name);
    const [then, since] = [stepWhen(r, before), stepWhen(r, x)];
    if (then !== since) words.push(`${name} runs ${since}, and no longer ${then}`);
    if (before.delivery !== x.delivery)
      words.push(`${name} ${HOW[x.delivery]}, where it ${WAS[before.delivery]}`);
    const [low, high] = [before.priority ?? 'normal', x.priority ?? 'normal'];
    if (low !== high) words.push(`${name} has the priority ${high}, and had ${low}`);
    if (before.tells !== x.tells)
      words.push(`${name} tells you ${x.tells === undefined ? 'each time' : `only when: ${plain(x.tells)}`}`);
  }
  for (const x of was.steps)
    if (!now.steps.some((y) => y.name === x.name)) words.push(`${plain(x.name)} is gone`);
  for (const x of now.inputs) if (!was.inputs.includes(x)) words.push(`it reads ${x} too`);
  for (const x of was.inputs) if (!now.inputs.includes(x)) words.push(`it reads ${x} no more`);
  return [...words, ...bookChanges(was.book, now.book)];
}
const LIMITS = [
  ['perOrder', 'the most for one order'],
  ['perDay', 'the most for a day'],
  ['loss', 'the loss at which it buys no more'],
] as const;
function bookChanges(was: BookPlan | undefined, now: BookPlan | undefined): string[] {
  if (now === undefined) return was === undefined ? [] : ['it keeps no book of play money any more'];
  const money = (b: BookPlan): string => `${b.startCash} ${b.currency}`;
  if (was === undefined) return [`it keeps a book of play money, from ${money(now)}`];
  const added = now.instruments.filter((x) => !was.instruments.includes(x));
  const gone = was.instruments.filter((x) => !now.instruments.includes(x));
  return [
    ...(money(was) === money(now)
      ? []
      : [
          `it begins a new book of play money, from ${money(now)}. The one from ${money(was)} is closed and stays`,
        ]),
    ...LIMITS.flatMap(([k, what]) => (was[k] === now[k] ? [] : [`${what} is ${now[k]}, and was ${was[k]}`])),
    ...(was.costBps === now.costBps
      ? []
      : [`a trade costs ${now.costBps} basis points, and cost ${was.costBps}`]),
    ...(added.length === 0 ? [] : [`it may trade ${added.join(', ')} too`]),
    ...(gone.length === 0 ? [] : [`it trades ${gone.join(', ')} no more`]),
    ...(was.against === now.against
      ? []
      : [
          now.against === undefined
            ? 'the book is compared with nothing any more'
            : `the book is compared with ${now.against} from now on`,
        ]),
  ];
}
/** What the owner signs. */
export const sheetWords = (r: Reader, s: System): string =>
  [
    `${plain(s.name)}: ${plain(s.purpose)}`,
    ...s.steps.map((x) => `- ${stepWords(r, x)}.`),
    `It is code. It asks no model, has no network of its own and sees nothing of yours${s.pages === undefined ? '' : ' but what you type into its pages'}. Before each step Xinu Bot reads these addresses for it, and no others:`,
    ...s.inputs.map((x) => `- ${x}`),
    ...(s.book === undefined
      ? []
      : [
          `It keeps a book of play money, from ${s.book.startCash} ${s.book.currency}. No real order is made.`,
        ]),
  ].join('\n');

const REASONS: Readonly<Record<string, string>> = {
  page_unread: 'a page that it reads could not be read',
  page_long: 'a page that it reads is too long',
  moved_away: 'a page that it reads has moved to another site, which you have not signed',
  stale_result: 'its data were too old',
  empty_result: 'its data were missing',
  not_repeatable: 'it gave two results for the same data',
  bad_result: 'its result had another form',
  bad_page: 'its page had another form',
  bad_picture: 'a picture on its page could not be used',
  forecast_wording: 'it spoke of what nobody knows',
  exit: 'its code ended with an error, as when a site changes its format',
  timeout: 'it took too long',
  bad_fill: 'it traded on paper what the book does not allow',
  digest: 'its files are not the ones that were checked',
};
export const reasonWords = (reason: string): string => REASONS[reason] ?? 'it failed';
export function lastLine(r: Reader, at: number, result: string, reason: string | null): string {
  const time = clockTime(at, ownerZone(r));
  if (result === 'failed') return `Failed ${time}: ${reasonWords(reason ?? '')}`;
  return `Ran ${time}, ${result === 'nothing' ? 'nothing to tell' : 'told you'}`;
}
