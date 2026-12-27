import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Account } from '../connections/types.ts';
import { type MailConnector, MOST_FILE_BYTES } from '../connectors/mail/index.ts';
import { readBody } from '../connectors/mail/extract.ts';
import { cutText } from '../connectors/mail/message.ts';
import type { Body, MailAttachment, Whole } from '../connectors/mail/types.ts';
import { type BookingFile, bookingFile } from '../connectors/shared/booking-files.ts';
import { saidEvents } from '../connectors/dav/events.ts';
import type { MaskSecrets } from '../connectors/shared/mask.ts';
import { decoded } from '../documents/csv/read.ts';
import { madeFile } from '../documents/files.ts';
import { DocFault } from '../documents/limits.ts';
import type { DocumentWork } from '../documents/module.ts';
import type { PassLine } from '../documents/pass.ts';
import { Unread } from '../documents/parser-process.ts';
import { XinuError } from '../errors.ts';
import type { Pictures } from '../pictures/types.ts';
import type { BlobStore } from '../store/blobs.ts';
import { visible } from '../web/fetch/visible.ts';
import { type ToldTime, type ToldWords, wordsOfEvents, wordsOfPass } from './told-times.ts';

// A ticket often lies beside the mail and not in it: a PDF, a photo, a page of its own, an entry for the calendar, a pass or a
// Word file. Its words are read here by code, and they go to the same question as the mail and under the same check: what does
// not stand in them is no value.

const MOST_FILES = 5;
const MOST_PAGES = 12;
/** Of a scan. Each page takes the reader of pictures some seconds. */
const MOST_SCANNED = 3;
/** A file for the calendar with a booking in it is far smaller. */
const MOST_CALENDAR = 1024 * 1024;
const MOST_EVENTS = 10;
/** Of all the files of one mail. The short ones come whole, and the long ones share what is left. */
const MOST_TEXT = 12_000;
/** Below this the reader of pictures may have taken one figure for another, and an hour that is wrong is worse than none. */
const SURE = 60;

export interface EnclosedParts {
  mail: Pick<MailConnector, 'at'>;
  mask: MaskSecrets;
  /** Null while the part that reads files is off. */
  documents: () => Promise<Pick<DocumentWork, 'work'> | null>;
  /** Null: nothing here reads pictures. */
  pictures: () => Pick<Pictures, 'note'> | null;
  blobs: () => Pick<BlobStore, 'put'>;
  /** Throws `disk_low` when no file may be kept now. */
  room: () => void;
}
export interface Enclosed {
  /** The words of each file that was read, without secrets. */
  texts: { name: string; text: string }[];
  /** The lines of these that tell a moment by another clock than that of its place. */
  times: ToldTime[];
  /** What tells these files from others with the same names: a mail that says "see the file" says nothing. */
  marks: string[];
  /** The names of those that nobody could read. */
  unread: string[];
  /** The names of those of which only the beginning was read. */
  cut: string[];
}
const NOTHING: Enclosed = { texts: [], times: [], marks: [], unread: [], cut: [] };

/** The words of the files of a mail that can hold a booking. The mail is of `labels`, and so is all of this. */
export async function enclosedIn(
  p: EnclosedParts,
  a: Account,
  w: Pick<Whole, 'id' | 'subject' | 'attachments'>,
  { labels, signal }: { labels: Labels; signal: AbortSignal },
): Promise<Enclosed> {
  const files = w.attachments.flatMap((f) => {
    const kind = bookingFile(f);
    return kind === null ? [] : [{ f, kind }];
  });
  if (files.length === 0) return NOTHING;
  const [read, marks, unread, times]: [Named[], string[], string[], ToldTime[]] = [[], [], [], []];
  for (const { f, kind } of files) {
    const name = p.mask(f.name).text.replaceAll(/\s+/g, ' ').slice(0, 120);
    const isOver = marks.length >= MOST_FILES || kind === 'closed' || f.size > MOST_FILE_BYTES;
    const bytes = isOver ? null : await bytesOf(p, a, w.id, f, signal);
    const words = bytes === null ? null : await wordsOf(p, kind, bytes, { labels, signal });
    // These two are made anew for each mail, with the hour of that in them, and say the same.
    const isMadeAnew = words !== null && (kind === 'calendar' || kind === 'pass');
    marks.push(bytes === null ? `${f.name}:${f.size}` : sha256Hex(isMadeAnew ? words.text : bytes));
    if (words === null) {
      unread.push(name);
      continue;
    }
    // The subject can name the code that stands in the file.
    const clean = p.mask(`${w.subject}\n${words.text}`).text;
    times.push(...(words.times ?? []));
    read.push({ name, text: clean.slice(clean.indexOf('\n') + 1).trim(), isWhole: words.isWhole });
  }
  const most = shares(read.map(({ text }) => text.length));
  return {
    texts: read.map(({ name, text }, i) => ({ name, text: cutText(text, most[i] ?? 0) })),
    ...{ times, marks, unread },
    cut: read.flatMap((x, i) => (x.isWhole && x.text.length === most[i] ? [] : [x.name])),
  };
}
interface Named extends Words {
  name: string;
}
interface Words extends Pick<ToldWords, 'text'>, Partial<Pick<ToldWords, 'times'>> {
  /** Not only its first pages. */
  isWhole: boolean;
}
/** How much of each is read, so that a long one with terms leaves room for the ticket that comes after it. */
function shares(lengths: readonly number[]): number[] {
  const out = lengths.map(() => 0);
  let left = MOST_TEXT;
  const byLength = lengths.map((length, i) => ({ length, i })).sort((a, b) => a.length - b.length);
  for (const [n, { length, i }] of byLength.entries()) {
    out[i] = Math.min(length, Math.floor(left / (byLength.length - n)));
    left -= out[i];
  }
  return out;
}

/** Null: the service does not give this file, as one that is only a link. What fails for another reason is tried again. */
async function bytesOf(
  p: EnclosedParts,
  a: Account,
  messageId: string,
  f: MailAttachment,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  try {
    return await p.mail.at(a, (b, c) => b.attachment(c, messageId, f.id, MOST_FILE_BYTES), { signal });
  } catch (e) {
    if (e instanceof XinuError && ['unsupported', 'not_found', 'invalid_argument'].includes(e.code))
      return null;
    throw e;
  }
}

/** Null: nobody could read it, or nobody can be sure of what was read. */
async function wordsOf(
  p: EnclosedParts,
  kind: BookingFile,
  bytes: Uint8Array,
  o: { labels: Labels; signal: AbortSignal },
): Promise<Words | null> {
  const of = (text: string | null, isWhole = true): Words | null =>
    text === null || text === '' ? null : { text, isWhole };
  if (kind === 'calendar') return eventsIn(bytes);
  if (kind === 'pass' || kind === 'word') return packed(p, kind, bytes, o.signal);
  if (kind === 'words') {
    const body = bodyOf(bytes);
    return of(body === null ? null : readBody(body).text);
  }
  if (kind === 'picture') return of(await seen(p, bytes, [0], 'application/octet-stream', o));
  const pages = await pagesOf(p, bytes, o.signal);
  if (pages === null || pages.length === 0) return null;
  if (pages.some((x) => x.trim() !== ''))
    return of(pages.slice(0, MOST_PAGES).join('\n\n'), pages.length <= MOST_PAGES);
  const scanned = pages.slice(0, MOST_SCANNED).map((_, i) => i + 1);
  return of(await seen(p, bytes, scanned, 'application/pdf', o), pages.length <= MOST_SCANNED);
}
/** Null: it is no calendar, or one with a time that nobody can place. */
function eventsIn(bytes: Uint8Array): Words | null {
  if (bytes.byteLength > MOST_CALENDAR) return null;
  try {
    const all = saidEvents(decoded(Buffer.from(bytes)).bytes.toString('utf8'), MOST_EVENTS + 1);
    const events = all.slice(0, MOST_EVENTS);
    const told = wordsOfEvents(events);
    // An entry of a page of its own says nothing to the eye that is not in its text.
    if (events.length === 0) return null;
    return { ...told, text: visible(told.text), isWhole: all.length === events.length };
  } catch (e) {
    if (e instanceof XinuError || e instanceof DocFault) return null;
    throw e;
  }
}
/** Null: it is no text, whatever its name says. */
function bodyOf(bytes: Uint8Array): Body | null {
  try {
    const text = decoded(Buffer.from(bytes)).bytes.toString('utf8');
    const isPage = /<(?:!doctype html|html|body|table|div|p)\b/i.test(text.slice(0, 4096));
    return { html: isPage ? text : null, text: isPage ? null : text, cut: false };
  } catch (e) {
    if (e instanceof DocFault) return null;
    throw e;
  }
}

/** The text of each page of a PDF, read in the process that has nothing but the file. */
async function pagesOf(p: EnclosedParts, bytes: Uint8Array, signal: AbortSignal): Promise<string[] | null> {
  const documents = await p.documents();
  if (documents === null) return null;
  try {
    const files = { input: madeFile('ticket.pdf', bytes) };
    const { pages } = (await documents.work(files, { work: { is: 'texts' }, signal })).answer;
    return Array.isArray(pages) ? pages.filter((x) => typeof x === 'string') : null;
  } catch (e) {
    // One with a password, one that is broken, or one that is no PDF whatever its name says.
    if (e instanceof Unread && !signal.aborted) return null;
    throw e;
  }
}

/** A Word file or a pass: a zip from outside, opened in that same process under the limits of every one. */
async function packed(
  p: EnclosedParts,
  kind: 'pass' | 'word',
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<Words | null> {
  const documents = await p.documents();
  if (documents === null) return null;
  try {
    const files = { input: madeFile(kind === 'pass' ? 'ticket.pkpass' : 'ticket.docx', bytes) };
    const { text, lines } = (await documents.work(files, { work: { is: 'words' }, signal })).answer;
    const told = Array.isArray(lines)
      ? wordsOfPass(lines as PassLine[])
      : { text: typeof text === 'string' ? text : '', times: [] };
    return told.text.trim() === '' ? null : { ...told, isWhole: true };
  } catch (e) {
    // One with a password, one that is broken or too large, or one that is something else whatever its name says.
    if (e instanceof Unread && !signal.aborted) return null;
    throw e;
  }
}

/** What Xinu Host reads in a picture, or on pages that are pictures. 0: the picture itself. */
async function seen(
  p: EnclosedParts,
  bytes: Uint8Array,
  pages: readonly number[],
  mediaType: string,
  { labels, signal }: { labels: Labels; signal: AbortSignal },
): Promise<string | null> {
  const pictures = p.pictures();
  if (pictures === null) return null;
  p.room();
  // No message has it, so it goes with the next sweep, and what was read in it goes too.
  const { sha256 } = await p.blobs().put(once(bytes), {
    ...{ mediaType, origin: 'untrusted', labels, maxBytes: MOST_FILE_BYTES },
  });
  const words: string[] = [];
  for (const page of pages) {
    signal.throwIfAborted();
    try {
      const note = await pictures.note(sha256, page);
      if ('pending' in note || note.fault !== undefined || note.confidence < SURE) return null;
      words.push(note.text);
    } catch (e) {
      if (!(e instanceof XinuError) || signal.aborted) throw e;
      return null;
    }
  }
  const text = words.join('\n\n').trim();
  return text === '' ? null : text;
}
// eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
async function* once(data: Uint8Array): AsyncGenerator<Uint8Array> {
  yield data;
}
