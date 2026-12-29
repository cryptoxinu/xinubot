import type { JsonObject } from '@xinu/proto';
import type { BrowserAct, ControlClass } from '../../browser/classify.ts';
import type { Judged } from '../../browser/page/tab.ts';
import type { ActResult } from '../../browser/types.ts';
import type { Risk } from '../../policy/types.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

/** What the owner allows of one act: which control, where, and everything that would be sent with it (rule 23). */
export interface Shown {
  act: BrowserAct;
  now: Judged;
  /** The address of the page. */
  url: string;
  files: readonly { name: string; size: number; sha256: string }[];
  /** The tool downloads what comes. */
  downloads: boolean;
}

const one = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** A text of somebody else keeps its lines, and none of them can look like one of ours. */
const quoted = (s: string): string => `“${s.replace(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/g, '\n    ')}”`;
const MOST_NAMES = 20;
const VERBS: Readonly<Record<BrowserAct['kind'], string>> = {
  ...{ click: 'Press', hover: 'Point at', type: 'Type into', select: 'Choose in', key: 'Press a key in' },
  ...{ scroll: 'Scroll', upload: 'Upload to' },
};

/** Words of ours around those of the page, each in marks of its own. Made anew before the act, it must be the same. */
export function shownAct({ act, now, url, files, downloads }: Shown): Uint8Array {
  const { line, facts, raw } = now;
  const name = one(line?.name ?? '');
  const seen = one(facts?.visibleText ?? '');
  const lines = [
    `${downloads ? 'Download with' : VERBS[act.kind]} ${line?.role ?? 'the page'} “${insideQuotes(name)}” on ${now.origin}`,
    `Page: ${url}`,
  ];
  if (seen !== '' && seen !== name) lines.push(`It reads: “${insideQuotes(seen)}”`);
  if (act.kind === 'key') lines.push(`Key: ${act.key}`);
  if (act.kind === 'type') lines.push(`Text: ${quoted(act.text)}`);
  if (act.kind === 'select') lines.push(`Choice: ${act.values.map((v) => quoted(one(v))).join(', ')}`);
  if (now.url !== null) lines.push(`Leads to: ${now.url}`);
  const form = facts?.form;
  if (form !== undefined && raw?.form != null) {
    if (form.actionOrigin !== now.origin) lines.push(`Sends to another site: ${form.actionOrigin}`);
    for (const f of raw.form.fields) {
      const value =
        f.value === null ? (f.isFilled ? '(a secret, filled)' : '(a secret, empty)') : quoted(f.value);
      if (f.isFilled || f.value === null) lines.push(`${quoted(one(f.label))}: ${value}`);
    }
    const { hidden } = raw.form;
    if (hidden.length > 0)
      lines.push(
        `and ${hidden.length} hidden ${hidden.length === 1 ? 'field' : 'fields'}: ${namesOf(hidden)}`,
      );
  }
  if (now.class === 'order') lines.push(...costOf(now.money));
  for (const f of files) lines.push(`File: ${quoted(one(f.name))}, ${f.size} bytes, ${f.sha256}`);
  return new TextEncoder().encode(lines.join('\n'));
}

/** What an order costs is known from the page alone, so its own lines stand there. */
function costOf(money: Judged['money']): string[] {
  if (money === undefined || money.count === 0) return ['The page names no sum.'];
  const more = money.count - money.said.length;
  return [
    ...money.said.map((l) => `The page says of money: “${insideQuotes(one(l))}”`),
    ...(more > 0 ? [`and ${more} more ${more === 1 ? 'line' : 'lines'} about money. Look at the page.`] : []),
  ];
}

const namesOf = (all: readonly string[]): string =>
  all
    .slice(0, MOST_NAMES)
    .map((n) => (n === '' ? 'one without a name' : quoted(one(n))))
    .concat(all.length > MOST_NAMES ? ['…'] : [])
    .join(', ');

const RISKS: Readonly<Record<ControlClass, readonly Risk[]>> = {
  ...{
    read: [],
    lookup: [],
    write: [],
    order: ['purchase'],
    sign: ['sign'],
    password_change: ['password_change'],
  },
  unclassified: ['unclassified_control'],
};
export const risksOf = (act: BrowserAct, c: ControlClass): Risk[] => [
  ...RISKS[c],
  // A file that leaves is always looked at by the owner.
  ...(act.kind === 'upload' && c !== 'unclassified' ? (['unclassified_control'] as const) : []),
];

/** A text or a choice for a search is done like a read, and what it tells the site is covered like a search (R-540). */
export const signedClass = (now: Judged): ControlClass =>
  now.class === 'read' && now.fillsSearch === true ? 'lookup' : now.class;

type Approved = { target: JsonObject } | undefined;
/**
 * Whether an act may be over although nobody knows what came of it. Only a press that looks something up may: nothing
 * hangs on it, and it can be made again. A download has a file or none, and of a write nobody may say "done" (U-7).
 */
export const mayEndUnclear = (op: string, approved: Approved): boolean =>
  op === 'act' && approved?.target['class'] === 'lookup';
/** What it gives the site stands in a field of the page, and that is all it was. Whatever is pressed may do more. */
const FILLS: ReadonlySet<BrowserAct['kind']> = new Set(['type', 'select']);
export type Done = Pick<ActResult, 'outcome' | 'dialog' | 'sent'>;
/**
 * What stands against saying "done" of an approved act (rule 19). `applied: false`: it came to nothing, for sure. Its
 * words are ours alone, so that they can stand in the row of the action.
 */
export function notDone(
  { outcome, dialog, sent }: Done,
  act: BrowserAct,
  approved: { target: JsonObject },
): { applied: false | 'unknown'; why: string } | null {
  if (FILLS.has(act.kind) && approved.target['class'] === 'read') return null;
  if (sent?.is === 'refused')
    return {
      applied: mayEndUnclear('act', approved) ? false : 'unknown',
      why: `the site answered ${sent.status ?? 'no'} to it`,
    };
  // The question was answered with "no" for the page, which mostly sends nothing then.
  if (dialog !== undefined && dialog.type !== 'alert' && outcome !== 'navigated') {
    const isNothing = outcome === 'no_change' && sent?.is === 'nothing';
    const why = 'the page asked a question after it, which was answered with no';
    return { applied: isNothing ? false : 'unknown', why };
  }
  if (sent?.is === 'waiting') return { applied: 'unknown', why: 'the site did not answer it in time' };
  if (outcome === 'unverified') return { applied: 'unknown', why: 'the page gave no answer after it' };
  if (sent?.is === 'lost')
    return { applied: 'unknown', why: 'the line to the site broke off before it answered' };
  return null;
}
/** What the model reads beside the outcome when that alone would say too much. */
export function answerOf({ sent }: Done, isApproved: boolean): string | null {
  switch (sent?.is) {
    case 'refused':
      return `the site answered ${sent.status ?? 'no'} to it`;
    case 'waiting':
      return 'the site has not answered yet: take a snapshot to see what comes of it';
    case 'lost':
      return 'the line to the site broke off before it answered: take a snapshot';
    case 'unseen':
      if (!isApproved) return null;
      return (
        `it was pressed${sent.status === undefined ? '' : `, and the other site that it went to answered ${sent.status}`}. ` +
        'What came of it is not known: take a snapshot to see what the site made of it, before you say that it is done'
      );
    case 'asked':
    case 'nothing':
    case 'taken':
    case undefined:
      return null;
  }
}

/** What is signed beside the payload. */
export const targetOf = (now: Judged, o: { account: string | null; url: string }): JsonObject => ({
  ...{ origin: now.origin, url: o.url, control: one(now.line?.name ?? '').slice(0, 200) },
  ...{ role: now.line?.role ?? '', class: signedClass(now) },
  ...(o.account === null ? {} : { account: o.account }),
  // Another sum anywhere on the page is another order, also below the lines that are shown.
  ...(now.money === undefined ? {} : { money: now.money.digest }),
});
