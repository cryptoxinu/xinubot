import type { SystemBook } from '@xinu/proto';
import { ownerZone, clockTime, dayOf } from '../engine/zone.ts';
import type { Reader } from '../engine/rows.ts';
import { whenWords } from '../scheduler/words.ts';
import { type Step, type System, hostsOf } from './manifest.ts';
import type { StepResult } from './result.ts';

const ROWS_SHOWN = 30;

/** Text of a step or a site is shown as it is: it makes no link, no picture and no heading of its own. */
export const plain = (s: string): string =>
  s.replace(/[\\`*_[\]<>|~]/g, (c) => `\\${c}`).replace(/^(\s*)([#+-]|\d+\.)(?=\s)/gm, '$1\\$2');
const cell = (v: string | number): string => plain(String(v)).replace(/\s+/g, ' ');

export function bookLine(b: SystemBook): string {
  const own = `On paper: ${b.value} ${b.currency}, from ${b.start}.`;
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
  const hosts = hostsOf(system);
  const from = hosts.length === 0 ? '' : `from ${hosts.join(', ')}`;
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
/** What the owner signs. */
export const sheetWords = (r: Reader, s: System): string =>
  [
    `${plain(s.name)}: ${plain(s.purpose)}`,
    ...s.steps.map((x) => `- ${stepWords(r, x)}.`),
    `It is code. It asks no model, has no network of its own and sees nothing of yours${s.pages === undefined ? '' : ' but what you type into its pages'}. Before each step Xinu Bot reads these addresses for it, and no others:`,
    ...s.inputs.map((x) => `- ${x}`),
    ...(s.book === undefined
      ? []
      : [`It keeps a book on paper, from ${s.book.startCash} ${s.book.currency}. No real order is made.`]),
  ].join('\n');

const REASONS: Readonly<Record<string, string>> = {
  page_unread: 'a page that it reads could not be read',
  stale_result: 'its data were too old',
  empty_result: 'its data were missing',
  not_repeatable: 'it gave two results for the same data',
  bad_result: 'its result had another form',
  bad_page: 'its page had another form',
  bad_picture: 'a picture on its page could not be used',
  forecast_wording: 'it spoke of what nobody knows',
  exit: 'its code ended with an error, as when a site changes its format',
  timeout: 'it took too long',
  digest: 'its files are not the ones that were checked',
};
export const reasonWords = (reason: string): string => REASONS[reason] ?? 'it failed';
export function lastLine(r: Reader, at: number, result: string, reason: string | null): string {
  const time = clockTime(at, ownerZone(r));
  if (result === 'failed') return `Failed ${time}: ${reasonWords(reason ?? '')}`;
  return `Ran ${time}, ${result === 'nothing' ? 'nothing to tell' : 'told you'}`;
}
