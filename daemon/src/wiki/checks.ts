import type { WikiPageKind } from '@xinu/proto';
import type { Redactor } from '../ports.ts';
import { phraseLists } from './recipes.ts';
import { MOST_LINE, MOST_SOURCES, type PageDraft, SECTIONS } from './types.ts';
import { type Value, areIn, valuesIn } from './values.ts';

/** What keeps a text off every page, in a word for the owner. */
export type Unfit = 'empty' | 'long' | 'form' | 'secret' | 'sensitive';
export const WHY_UNFIT: Readonly<Record<Unfit, string>> = {
  empty: 'there is nothing in it',
  long: `a line has at most ${MOST_LINE} characters`,
  form: 'a line is plain text, without a link, brackets or marks',
  secret: 'it holds what looks like a code, a password or an account number',
  sensitive: 'health, pay, papers and home addresses are kept off the pages',
};

const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&').replace(/\s+/g, '\\s+');
const NEVER = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${Object.values(phraseLists('never.yaml')).flat().map(escaped).join('|')})(?![\\p{L}\\p{N}])`,
  'iu',
);
const IBAN = /(?<![A-Z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![A-Z0-9])/;
const LONG_NUMBER = /\d{9,}/;
const MARKS = /[<>[\]{}`|\\*_#\p{Cc}\p{Cf}]|https?:|www\./iu;

/** Rule 12, for what a model or somebody else wrote: a line, a name, and what is drawn beside them. */
export const unfit = (redactor: Pick<Redactor, 'redact'>, text: string, most = MOST_LINE): Unfit | null =>
  misshapen(redactor, text, most) ?? (NEVER.test(text) ? 'sensitive' : null);
/** The same for what the owner writes themselves, whatever it is about. */
export function misshapen(
  redactor: Pick<Redactor, 'redact'>,
  text: string,
  most = MOST_LINE,
): Exclude<Unfit, 'sensitive'> | null {
  if (text.trim() === '') return 'empty';
  if (text.length > most) return 'long';
  if (MARKS.test(text)) return 'form';
  if (IBAN.test(text) || LONG_NUMBER.test(text)) return 'secret';
  return redactor.redact(text, 'store', { thread: null }).text === text ? null : 'secret';
}
/** A name that people gave: with no word of it when it may not stand on a page. */
export const UNNAMED = 'Unnamed';
export const nameShown = (redactor: Pick<Redactor, 'redact'>, name: string): string =>
  unfit(redactor, name, 300) === null ? name : UNNAMED;

export interface CheckedLine {
  section: string;
  text: string;
  sources: string[];
  against?: string;
}
/** What was sent of a source in this call: rule 11 holds a line against that alone. */
export type Sent = ReadonlyMap<string, ReadonlySet<Value | null>>;
export const sentOf = (texts: ReadonlyMap<string, string>): Sent =>
  new Map([...texts].map(([id, text]) => [id, valuesIn(text)]));

/** One line of a draft, or null when any rule is against it. `ownerLines`: those that it may say to disagree with. */
export function checkedLine(
  redactor: Pick<Redactor, 'redact'>,
  kind: WikiPageKind,
  line: PageDraft['add'][number],
  sent: Sent,
  ownerLines: ReadonlySet<string>,
): CheckedLine | null {
  const text = line.text.trim();
  const sources = [...new Set(line.sources)];
  if (sources.length === 0 || sources.length > MOST_SOURCES || sources.length !== line.sources.length)
    return null;
  if (!SECTIONS[kind].includes(line.section) || unfit(redactor, text) !== null) return null;
  for (const id of sources) {
    const values = sent.get(id);
    if (values === undefined || !areIn(text, values)) return null;
  }
  const { against } = line;
  if (against === undefined || against === null) return { section: line.section, text, sources };
  return ownerLines.has(against) ? { section: 'open', text, sources, against } : null;
}
