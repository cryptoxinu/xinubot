import type { JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { sourceRef } from '../connections/registry.ts';
import type { CalendarConnector, CalendarEvent } from '../connectors/calendar/index.ts';
import type { MailConnector } from '../connectors/mail/index.ts';
import { mailRow, ownOf } from '../connectors/mail/index.ts';
import { cutText } from '../connectors/mail/message.ts';
import { linkOf, refText, senderOf, threadOfRef } from '../connectors/mail/waiting.ts';
import { domainOf } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { MessageEvent } from '../connectors/shared/message-source.ts';
import type { ContactTime } from './contact-times.ts';
import { type EnclosedParts, enclosedIn } from './enclosed.ts';
import type { ToldTime } from './told-times.ts';

// A mail or a meeting that may say something for a tracker: what a firing tells of it, and all of it once it is read.

/** Of a longer one the beginning is read. */
const MOST_TEXT = 12_000;
/** Of a thread, to see whether the owner has answered. */
const MOST_THREAD = 30;

/** What a firing tells of one: who was there and when, and no word of it. */
export interface Told extends ContactTime {
  /** The addresses of those who wrote it, or who met the owner. */
  handles: string[];
}
const strings = (v: unknown): v is string => typeof v === 'string' && v !== '';

/**
 * The one who wrote a mail counts when the receiving server says that it is theirs, and nobody else in it: anybody can
 * put an address into the line of those who get it.
 */
function ofMail(e: JsonObject): Told | null {
  const { kind, accountId, itemId, conversation, at, authenticated, participants } =
    e as unknown as Partial<MessageEvent>;
  const sender = participants?.[0]?.handle;
  if (kind !== 'mail' || authenticated !== true || sender?.kind !== 'email') return null;
  if (!strings(accountId) || !strings(itemId) || !strings(conversation) || typeof at !== 'number')
    return null;
  const ref = refText({ account: accountId, threadId: conversation, messageId: itemId });
  return { kind: 'mail', accountId, ref, at, handles: [sender.value] };
}
/**
 * A meeting counts once it has ended, when the owner called it or said that they come: anybody can send an invitation with
 * any names in it. Whoever declined was not there.
 */
function ofMeeting(e: JsonObject): Told | null {
  const { when, event } = e as { when?: unknown; event?: JsonObject };
  if (when !== 'after' || typeof event !== 'object') return null;
  const { id, account, endUtc, calledBy, ownersAnswer, people } = event;
  const at = typeof endUtc === 'string' ? Date.parse(endUtc) : NaN;
  const isTheirs = calledBy === undefined || ownersAnswer === 'accepted';
  if (!isTheirs || !strings(id) || !strings(account) || Number.isNaN(at)) return null;
  const there = (Array.isArray(people) ? (people as JsonObject[]) : [])
    .filter((p) => p['owner'] !== true && p['answer'] !== 'declined')
    .flatMap((p) => (typeof p['address'] === 'string' ? [p['address']] : []));
  const caller = typeof calledBy === 'string' && calledBy.includes('@') ? [calledBy] : [];
  const handles = [...new Set([...there, ...caller])];
  return handles.length === 0
    ? null
    : { kind: 'event', accountId: account, ref: eventRef(account, id), at, handles };
}
export const toldBy = (e: JsonObject): Told | null => (e['kind'] === undefined ? ofMeeting(e) : ofMail(e));

const eventRef = (account: string, id: string): string => `${account}/${encodeURIComponent(id)}`;
const eventIn = (ref: string): { account: string; id: string } => {
  const [account = '', id = ''] = ref.split('/');
  return { account, id: decodeURIComponent(id) };
};

export interface Participant {
  address: string;
  name: string | null;
}
/** One of them, read. Everything in it is from outside. */
export interface SourceItem {
  kind: 'mail' | 'event';
  ref: string;
  accountId: string;
  at: number;
  /** Without secrets, and of a mail without what it quotes. */
  text: string;
  /** The lines of it that tell a moment by another clock than that of its place, as a file for a calendar does. */
  times?: ToldTime[];
  /** A digest of who said what: the same mail comes a second time with another id. */
  content: string;
  labels: Labels;
  senderDomain?: string;
  /** Who wrote it, or who met the owner. */
  people: Participant[];
  subject: string;
  /** For a card. Empty: the service has no such place. */
  link: string;
  sender: string;
  /** Written by a program. */
  isAutomatic: boolean;
  /** The owner has written into this conversation since. */
  isAnswered: boolean;
  /** The mail's own subject and words, where `text` has those of its files as well. */
  own?: string;
  /** The words of each of those files. */
  files?: string[];
  /** The names of files beside it that can hold what is asked, and that nobody could read. */
  unread?: string[];
  /** And of those of which only the beginning was read. */
  cut?: string[];
}

export interface ItemParts {
  mail: () => MailConnector | null;
  calendar: () => CalendarConnector | null;
  read: <T>(fn: (r: Reader) => T) => T;
  /** With it the files of a mail are read as well, for whoever looks for a booking. */
  enclosed?: Omit<EnclosedParts, 'mail'>;
}
const off = (what: string): XinuError => new XinuError('unsupported', `${what} is switched off`);
const labelsIn = (space: string, source: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: [source] },
});

/** Reads it at its service, as it is now. Null: it is gone, or it is none of those that count any more. */
export async function itemAt(
  p: ItemParts,
  space: string,
  { kind, ref }: Pick<ContactTime, 'kind' | 'ref'>,
  signal: AbortSignal,
): Promise<SourceItem | null> {
  try {
    return await (kind === 'mail' ? mailAt(p, space, ref, signal) : meetingAt(p, space, ref, signal));
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return null;
    throw e;
  }
}

async function mailAt(
  p: ItemParts,
  space: string,
  ref: string,
  signal: AbortSignal,
): Promise<SourceItem | null> {
  const [mail, at] = [p.mail(), threadOfRef(ref)];
  if (mail === null) throw off('the mail');
  if (at === null) return null;
  const a = p.read((r) => mailRow(r, at.account, space));
  const all = await mail.wholeThread(a, at, MOST_THREAD, { signal });
  // An old one of a long thread is not among the newest of it.
  const w = all.find((x) => x.id === at.messageId) ?? (await mail.whole(a, at, { signal }));
  const from = w.from?.handle.value;
  if (from === undefined || w.authenticated !== 'pass' || w.away || w.sent || ownOf(a).includes(from))
    return null;
  const m = mail.message(a, w);
  const own = cutText(`Subject: ${m.subject}\n\n${m.text}`, MOST_TEXT);
  const labels = labelsIn(space, sourceRef(a.id, at.threadId));
  const files =
    p.enclosed === undefined ? null : await enclosedIn({ ...p.enclosed, mail }, a, w, { labels, signal });
  const marks = files === null || files.marks.length === 0 ? [] : [files.marks];
  return {
    ...{ kind: 'mail', ref, accountId: a.id, at: w.date, subject: m.subject, labels },
    text: [own, ...(files?.texts.map(({ name, text }) => `[file: ${name}]\n${text}`) ?? [])].join('\n\n'),
    content: sha256Hex(JSON.stringify([from, own, ...marks])),
    ...(files === null
      ? {}
      : { own, files: files.texts.map((f) => f.text), unread: files.unread, cut: files.cut }),
    ...(files === null || files.times.length === 0 ? {} : { times: files.times }),
    senderDomain: domainOf(from),
    people: [{ address: from, name: w.from?.name ?? null }],
    ...{ link: linkOf(a, w), sender: senderOf(m.from, w), isAutomatic: w.automatic },
    isAnswered: all.some((x) => x.sent && x.date > w.date),
  };
}

async function meetingAt(
  p: ItemParts,
  space: string,
  ref: string,
  signal: AbortSignal,
): Promise<SourceItem | null> {
  const calendar = p.calendar();
  if (calendar === null) throw off('the calendar');
  const { account, id } = eventIn(ref);
  const a = p.read((r) => calendar.row(r, account, space));
  const { event: e } = await calendar.get(a, id, { signal });
  if (!isMet(e)) return null;
  const people = e.attendees
    .filter((x) => x.isMe !== true && x.response !== 'declined')
    .map(({ address, name = null }) => ({ address, name }));
  if (!e.isMine && e.organiser !== undefined && !people.some((x) => x.address === e.organiser))
    people.push({ address: e.organiser, name: null });
  const text = cutText(
    [`Meeting: ${e.title}`, e.location ?? '', e.notes ?? ''].filter((x) => x !== '').join('\n\n'),
    MOST_TEXT,
  );
  return {
    ...{ kind: 'event', ref, accountId: a.id, at: e.endUtc, text, subject: e.title, people },
    content: sha256Hex(JSON.stringify([id, e.endUtc, text])),
    labels: labelsIn(space, sourceRef(a.id)),
    ...{ link: '', sender: '', isAutomatic: false, isAnswered: false },
  };
}
const isMet = (e: CalendarEvent): boolean =>
  e.status !== 'cancelled' && (e.isMine || e.myResponse === 'accepted');
