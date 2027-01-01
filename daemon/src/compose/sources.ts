import type { Json, JsonObject, Labels } from '@xinu/proto';
import { type DateText, dateText, monthOf } from '../documents/dates.ts';
import { docFile } from '../documents/files.ts';
import { currencyOf } from '../documents/formats.ts';
import { DocFault } from '../documents/limits.ts';
import type { DocumentWork } from '../documents/module.ts';
import { numberText } from '../documents/numbers.ts';
import { Unread } from '../documents/parser-process.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { plainName } from '../file-jobs/folder.ts';
import { openTo, workOf } from '../memory/pass/own-messages.ts';
import type { Store } from '../store/index.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { NONE } from '../tools/labels.ts';
import type { ToolContext } from '../tools/types.ts';
import { labelsOfRows } from '../trackers/query.ts';
import { findCollection, findRow, isGone, titleOf } from '../trackers/rows.ts';
import { saidOn, wordsOf } from '../trackers/said.ts';
import { requireSight } from '../trackers/store.ts';
import type { FieldDef } from '../trackers/types.ts';
import { shown } from '../trackers/values.ts';
import { withoutUnseen } from '../documents/make/letters.ts';
import { type History, historyOf } from './read-before.ts';
import type { FieldType } from './template.ts';

/** Where a value comes from. A model names the place, and code reads the value there (rule 4). */
export type SourceRef =
  | { tracker: { collection: string; record: string; field: string; rev: number } }
  | { file: { path: string; page?: number }; quote: string }
  | { read: { ref: string }; quote: string }
  | { ownerWords: { messageId?: string; quote: string } };
/** The value of a field as a version keeps it, with the place it was read at. */
export interface Field {
  type: FieldType;
  /** As it stands on the page. */
  value: string;
  /** Of a date. */
  day?: string;
  /** The place, with the revision of a row or the digest of a file. */
  source: JsonObject;
  /** The same in words, for the owner. */
  from: string;
}
export type Fields = Readonly<Record<string, Field>>;

const object = (properties: Record<string, Json>, required: string[]): Json => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const QUOTE: Json = { type: 'string', minLength: 1, maxLength: 500 };
/** One of four forms. `refOf` holds it to one, as most providers take no choice between forms. */
export const SOURCE: Json = {
  ...{ type: 'object', additionalProperties: false },
  properties: {
    tracker: object(
      {
        ...{ collection: { type: 'string', maxLength: 64 }, record: { type: 'string', maxLength: 64 } },
        ...{ field: { type: 'string', maxLength: 64 }, rev: { type: 'integer', minimum: 1 } },
      },
      ['collection', 'record', 'field', 'rev'],
    ),
    file: object(
      { path: { type: 'string', minLength: 1, maxLength: 4096 }, page: { type: 'integer', minimum: 1 } },
      ['path'],
    ),
    read: object({ ref: { type: 'string', minLength: 1, maxLength: 2048 } }, ['ref']),
    quote: QUOTE,
    ownerWords: object({ messageId: { type: 'string', maxLength: 40 }, quote: QUOTE }, ['quote']),
  },
  description:
    'one of: {tracker} a cell at its revision; {file, quote}, never a file that you wrote yourself; {read, quote} a web page or a mail that you read in this conversation, ref: its address or messageId; {ownerWords} what the owner wrote in this conversation, the newest message that has it. quote: the value alone, letter for letter, such as "3 March 2027"',
};

const wrong = (why: string, field = 'source'): never => {
  throw new XinuError('invalid_argument', why, { field });
};
const unclear = (why: string): never => {
  throw new XinuError('ambiguous_target', why, { field: 'source' });
};
export function refOf(given: unknown): SourceRef {
  const keys = Object.keys(given as object)
    .sort()
    .join();
  return keys === 'tracker' || keys === 'ownerWords' || keys === 'file,quote' || keys === 'quote,read'
    ? (given as SourceRef)
    : wrong('a source is a tracker, or a file or something read with its quote, or ownerWords');
}

export interface SourceParts {
  store: () => Store;
  files: () => FileParts;
  documents: () => DocumentWork;
}
export interface Read {
  field: Field;
  labels: Labels;
  /** Of the owner's words: the whole message that holds the quote. */
  message?: string;
}

/** Nothing is read for a document whose fields all come from trackers or the owner. */
export function previous(p: SourceParts, ctx: ToolContext, sources: readonly SourceRef[]): () => History {
  const refs = new Set(sources.flatMap((s) => ('read' in s ? [s.read.ref] : [])));
  let history: History | undefined;
  return () => (history ??= p.store().readTx((r) => historyOf(r, ctx.blobs, ctx.threadId, refs)));
}
/**
 * `type`: what the template says of the field. Without one the value itself says it. `before`: what the field holds now. A date
 * without a year keeps the year of that.
 */
export async function readSource(
  p: SourceParts,
  ref: SourceRef,
  ctx: ToolContext,
  o: { type?: FieldType; before?: Field },
  history: () => History,
): Promise<Read> {
  if ('tracker' in ref) return p.store().readTx((r) => cell(r, ref.tracker, ctx, o.type));
  if ('ownerWords' in ref) {
    const { quote } = ref.ownerWords;
    const { id, words, isAgain } = p.store().readTx((r) => messageWith(r, ref.ownerWords, ctx));
    const field = {
      ...formed(quote, words, { ...o, isAgain }),
      ...{ source: { ownerWords: { messageId: id, quote } }, from: 'What you wrote in this chat' },
    };
    return { field, labels: NONE, message: words };
  }
  const { quote } = ref;
  if ('read' in ref) {
    const found = history().read(ref.read.ref, (text) => holds(text, quote));
    if (found === undefined)
      return wrong('no page or mail with this ref that was read in this conversation holds the quote');
    const field = {
      ...formed(quote, found.text, o),
      ...{ source: { read: { ref: ref.read.ref }, quote }, from: found.name.slice(0, 300) },
    };
    return { field, labels: found.labels };
  }
  const { path, page } = ref.file;
  const file = await docFile(p.files(), path, ctx);
  const { answer, tags } = await p
    .documents()
    .work({ input: file }, { work: { is: 'texts' }, signal: AbortSignal.any([ctx.signal, ctx.stopping]) })
    .catch(notRead);
  const pages = answer['pages'] as string[];
  if (page !== undefined && page > pages.length) wrong(`the file has ${pages.length} pages`);
  const at = page ?? pages.findIndex((text) => holds(text, quote)) + 1;
  const text = pages[at - 1];
  if (text === undefined || !holds(text, quote)) return wrong('the quote does not stand in this file');
  const tag = tags.input ?? '';
  const { labels, origin } = await file.knownOf(tag);
  if (origin === 'agent' || history().isOwnWork(tag))
    return wrong('you wrote this file yourself, so it proves nothing. Name the place that its value is from');
  const name = plainName(file.name, tag);
  return {
    field: {
      ...formed(quote, text, o),
      ...{ source: { file: { sha256: tag, page: at }, quote }, from: `${name}, page ${at}`.slice(-300) },
    },
    labels,
  };
}

/** The row of the tool that says so to the owner. */
export const UNREAD = 'unread';
export function notRead(e: unknown): never {
  const fault = e instanceof Unread ? e.fault : e;
  if (!(fault instanceof DocFault)) throw e;
  const { code, message } = fault;
  throw new XinuError(code, message, code === 'unsupported' ? { notYet: UNREAD } : {});
}

function cell(
  r: Reader,
  { collection, record, field: name, rev }: Extract<SourceRef, { tracker: unknown }>['tracker'],
  ctx: ToolContext,
  wanted: FieldType | undefined,
): Read {
  const c = requireSight(r, findCollection(r, ctx.space, collection), collection, ctx.bot);
  const row = findRow(r, record);
  if (row === null || row.space !== ctx.space || row.collection !== collection || row.deletedAt !== null)
    throw new XinuError('not_found', 'there is no such row in this tracker');
  const def = c.schema.fields.find((f) => f.name === name);
  if (def === undefined) return wrong(`the tracker has no field ${name}`);
  if (row.rev !== rev)
    throw new XinuError('conflict', `the row has changed: it is at revision ${row.rev}. Read it again`, {
      rev: row.rev,
    });
  const value = row.data[name];
  if (value === undefined || value === null || value === '' || isGone(value))
    return wrong(`${name} is empty in this row`);
  const type = wanted ?? TYPES[def.type];
  const text = shown(value);
  // A number of a tracker has one meaning. Only a text of it has to be read.
  const isRead = def.type === 'number' || def.type === 'money';
  return {
    field: {
      ...(isRead && type !== undefined && type !== 'date'
        ? { type, value: text }
        : formed(text, text, type === undefined ? {} : { type })),
      source: { tracker: { collection, record, field: name, rev } },
      from: `${collection}: ${titleOf(c, row.data)}, ${name}`.slice(0, 300),
    },
    labels: labelsOfRows(r, c, [row]),
  };
}
const TYPES: Partial<Record<FieldDef['type'], FieldType>> = {
  ...{ date: 'date', money: 'money', number: 'number' },
};

/** The message of the owner that holds the words, in this conversation alone. `isAgain`: they have written them twice. */
function messageWith(
  r: Reader,
  { messageId, quote }: { messageId?: string; quote: string },
  ctx: ToolContext,
): { id: string; words: string; isAgain: boolean } {
  const all = ownMessages(r, ctx).filter((m) => holds(m.words, quote));
  const one = all.find((m) => messageId === undefined || m.id === messageId);
  return one === undefined
    ? wrong('the owner has not written this in this conversation. Quote their own words, or ask them')
    : { ...one, isAgain: all.length > 1 };
}
/**
 * What the owner has typed or spoken in this conversation, the newest first, but for what was for one model alone that
 * never answered (R-736).
 */
export function ownMessages(
  r: Reader,
  { threadId, space, runId }: Pick<ToolContext, 'threadId' | 'space' | 'runId'>,
): { id: string; words: string }[] {
  const ids = r
    .prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n DESC")
    .all([threadId])
    .map((m) => String(m['id']));
  const open = openTo(r, workOf(r, runId), ids);
  return ids
    .filter((id) => open.has(id) && saidOn(r, id, space) !== null)
    .map((id) => ({ id, words: wordsOf(r, id) }));
}

export const squeezed = (text: string): string => withoutUnseen(text).replaceAll(/\s+/g, ' ').trim();
/** Whether what stands around a quote belongs to its first or last word or number. */
export const isCut = (before: string, one: string, after: string): boolean =>
  (/^[\p{L}\p{N}]/u.test(one) && /(?:[\p{L}\p{N}]|\d[.,'’/-]|(?:^|\s)[-−])$/u.test(before)) ||
  (/[\p{L}\p{N}]$/u.test(one) && /^(?:[\p{L}\p{N}]|[.,'’/-]\d)/u.test(after));
/** The places of a quote that are no part of a longer word or number: "3 March" is not in "13 March". */
function placesOf(text: string, quote: string): number[] {
  const [all, one] = [squeezed(text), squeezed(quote)];
  const out: number[] = [];
  if (one === '') return out;
  for (let at = all.indexOf(one); at >= 0; at = all.indexOf(one, at + 1)) {
    const [before, after] = [all.slice(0, at), all.slice(at + one.length)];
    if (!isCut(before, one, after)) out.push(at);
  }
  return out;
}
const holds = (text: string, quote: string): boolean => placesOf(text, quote).length > 0;

const MONTHS = [
  ...['January', 'February', 'March', 'April', 'May', 'June', 'July'],
  ...['August', 'September', 'October', 'November', 'December'],
];
/** The one form of a day in the look that ships. */
export function dayWords(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${d ?? 0} ${MONTHS[(m ?? 1) - 1] ?? ''} ${y ?? 0}`;
}
const DAY_ALONE = /^(\d{1,2})(?:st|nd|rd|th)?\.? (?:of )?(\p{L}+)\.?$/u;
const MONTH_ALONE = /^(\p{L}+)\.? (\d{1,2})(?:st|nd|rd|th)?$/u;

/**
 * The value in the form of the page. What can be read in two ways is not guessed (rule 15). `isAgain`: the owner was asked and
 * has written the same once more, so it stands as they write it.
 */
function formed(
  quote: string,
  text: string,
  { type, before, isAgain = false }: { type?: FieldType; before?: Field; isAgain?: boolean },
): Pick<Field, 'type' | 'value' | 'day'> {
  const value = squeezed(quote);
  // The template wants its words as they are, and even so nobody can tell what 03/04/2027 is.
  if (type === 'text') return { type, value: isAgain ? value : clear(value) };
  if (type === 'date' || (type === undefined && isDate(value, before))) {
    const day = dayOf(value, text, before?.day);
    return { type: 'date', value: dayWords(day), day };
  }
  const read = numberText(value);
  if (type === undefined && read === null) return { type: 'text', value: isAgain ? value : clear(value) };
  if (!/\d/.test(value)) return wrong(`"${value}" is no ${type === 'money' ? 'amount' : 'number'}`);
  // 1.234 is a little more than one, or more than a thousand. With a comma it is a thousand, as English writes it.
  if (!isAgain && /^[^\d]*\d{1,3}\.\d{3}[^\d]*$/.test(value)) return twoNumbers(value);
  return { type: type ?? (read?.unit === undefined ? 'number' : 'money'), value };
}
const twoNumbers = (value: string): never =>
  unclear(`"${value}" can be read in two ways. Ask the owner which number is meant`);
const twoDays = (value: string): never =>
  unclear(`"${value}" can be read in two ways. Ask the owner which day is meant`);

/** Whether a value of which nobody has said a type is a day. Without a year it is one only where a day stood before. */
function isDate(value: string, before: Field | undefined): boolean {
  const read = dateText(value);
  if (read !== null) return read.time === '';
  const month = DAY_ALONE.exec(value)?.[2] ?? MONTH_ALONE.exec(value)?.[1];
  return before?.day !== undefined && month !== undefined && monthOf(month) > 0;
}
const DAY_IN_WORDS = /(?<![\d./-])\d{1,4}([./-])\d{1,2}\1\d{1,4}(?![\d/-]|\.\d)/g;
const AMOUNT_IN_WORDS =
  /(?:(?<![\p{L}.])([\p{L}\p{Sc}.]{1,4})\s?)?(?<![\d.,'’])(\d{1,3}\.\d{3})(?![\d'’]|[.,]\d)(?:\s?([\p{L}\p{Sc}]{1,4})(?!\p{L}))?/gu;
/** Words, as long as no day and no amount among them can mean two things. */
function clear(value: string): string {
  for (const [day] of value.matchAll(DAY_IN_WORDS)) {
    const read = dateText(day);
    if (read !== null && daysOf(read).length > 1) return twoDays(day);
  }
  for (const [amount, before = '', , after = ''] of value.matchAll(AMOUNT_IN_WORDS))
    if ([before, after].some((unit) => unit !== '' && currencyOf(unit) !== null))
      return twoNumbers(amount.trim());
  return value;
}
/** The days that a text can mean. Nobody writes points between numbers with the month in front. */
function daysOf({ days, hasPoints }: DateText): string[] {
  const dayFirst = hasPoints === true ? (days.dmy ?? days.ymd) : undefined;
  return dayFirst === undefined ? [...new Set(Object.values(days))] : [dayFirst];
}
function dayOf(value: string, text: string, before: string | undefined): string {
  const [, d, m] = DAY_ALONE.exec(value) ?? [];
  const [, m2, d2] = MONTH_ALONE.exec(value) ?? [];
  const [day, month] = [d ?? d2, monthOf(m ?? m2 ?? '')];
  if (day !== undefined && month > 0) {
    // The year may stand right behind it, and belongs to it then.
    const all = squeezed(text);
    if (placesOf(text, value).some((at) => /^,? \d{4}\b/.test(all.slice(at + value.length))))
      return wrong('the quote leaves out the year that stands behind it');
    if (before === undefined)
      return unclear(`"${value}" has no year. Ask the owner which one, and quote the whole date`);
    return onlyDay(dateText(`${day} ${MONTHS[month - 1] ?? ''} ${before.slice(0, 4)}`), value);
  }
  return onlyDay(dateText(value.replace(/(\d)(?:st|nd|rd|th)\b/, '$1')), value);
}
function onlyDay(read: DateText | null, value: string): string {
  if (read === null) return wrong(`"${value}" is no date`);
  const [day = '', ...others] = daysOf(read);
  if (others.length > 0 || read.isShort === true) return twoDays(value);
  return day;
}

/**
 * Whether the owner's words mean this field and no other one of its kind (rule 15). A field is meant when the words name
 * it better than each other: with more of the words of its name, and nearer to the value.
 */
export function requireMeant(message: string, quote: string, name: string, others: readonly string[]): void {
  if (others.length === 0) return;
  const text = squeezed(message).toLowerCase();
  const [at = 0] = placesOf(text, quote.toLowerCase());
  const own = fitOf(text, at, name);
  if (others.map((o) => fitOf(text, at, o)).every((o) => own.words > o.words || isNearer(own, o))) return;
  unclear(
    `the owner's words fit more than one field: ${[name, ...others].join(', ')}. Ask which one is meant`,
  );
}
interface Fit {
  words: number;
  isWhole: boolean;
  away: number;
}
/** Two that are both named in full: the one that is named nearer to the value is meant. */
const isNearer = (own: Fit, other: Fit): boolean =>
  own.isWhole && other.isWhole && own.words === other.words && own.away < other.away;
function fitOf(text: string, at: number, name: string): Fit {
  const words = name.split('_').filter((w) => w !== '');
  const inFront = text.slice(0, at);
  const isInFront = words.every((w) => inFront.includes(w));
  const where = isInFront ? inFront : text;
  const found = words.filter((w) => where.includes(w));
  const away = found.map((w) => (isInFront ? at - where.lastIndexOf(w) : text.length + where.indexOf(w)));
  return { words: found.length, isWhole: found.length === words.length, away: Math.max(0, ...away) };
}
