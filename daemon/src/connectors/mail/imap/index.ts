import { createHash } from 'node:crypto';
import { ConnectionError } from '../../../connections/oauth.ts';
import type { Credentials } from '../../../connections/types.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import { XinuError } from '../../../errors.ts';
import { domainOf, parseHandle } from '../../shared/handles.ts';
import { RecentLook } from '../../shared/recent-look.ts';
import { nameless, wordsOf } from '../gmail.ts';
import {
  HEAD_LINES,
  type HeaderLine,
  LINK_LINES,
  MESSAGE_ID,
  decodedAs,
  decodedWords,
  disprovedIn,
  idsIn,
  isAutomatic,
  isInlinePicture,
  isMarked,
  lineOf,
  linkedBy,
  peopleIn,
  subjectOf,
  valuesOf,
} from '../headers.ts';
import { listOf } from '../leave.ts';
import { threadPage } from '../thread-page.ts';
import type {
  Body,
  Changes,
  Filed,
  Found,
  Head,
  Linked,
  Lost,
  MailAttachment,
  MailBackend,
  MailQuery,
  Profile,
  Standing,
  Whole,
} from '../types.ts';
import { beforeIt } from '../post/types.ts';
import { type Part, linesOf, partsOf, sizeOf, unpacked } from './parts.ts';
import { type Box, type Fetched, ImapNo, type Opened, Session, type SessionParts } from './session.ts';
import type { Arg } from './wire.ts';

// Any mailbox with a server of IMAP, iCloud first. The server gives neither ids that last nor threads, so both are made
// here: an id is the mailbox, its number and that of the mail, and a thread is known by its first mail.

const DAY = 24 * 60 * 60_000;
/** Mailboxes that are looked through for one question. */
const MOST_BOXES = 30;
const PIECE = 200;
const MOST_CHANGES = 2000;
/** Of the text of one mail, as it is sent. */
const MOST_TEXT = 3 * 1024 * 1024;
const SNIPPET = 300;
const SNIPPET_BYTES = 2048;
/** Looked at for one with a file, which no server can be asked for. */
const LOOKED_AT = 300;
const AGAIN_MS = [1000, 3000];

/** Where the mail of an address lies, for services whose address says it. All of them want a password for one program. */
const SERVERS: Readonly<Record<string, string>> = {
  ...{ 'icloud.com': 'imap.mail.me.com', 'me.com': 'imap.mail.me.com', 'mac.com': 'imap.mail.me.com' },
  ...{ 'fastmail.com': 'imap.fastmail.com', 'fastmail.fm': 'imap.fastmail.com' },
  ...{ 'yahoo.com': 'imap.mail.yahoo.com', 'aol.com': 'imap.aol.com' },
  ...{ 'gmx.net': 'imap.gmx.net', 'gmx.de': 'imap.gmx.net', 'web.de': 'imap.web.de' },
};
const ICLOUD = 'imap.mail.me.com';

/** What the owner has entered, in the form in which it is used. */
export interface Entered {
  address: string;
  host: string;
  password: string;
}
export function enteredIn(c: Pick<Credentials, 'entry'>): Entered {
  const address = parseHandle('email', c.entry('address') ?? '')?.value;
  const password = (c.entry('password') ?? '').trim();
  // Nothing of it was refused by anybody: it is not whole yet.
  if (address === undefined || password === '') throw new ConnectionError('key_missing');
  const given = (c.entry('server') ?? '').trim().toLowerCase().replace(/\.$/, '');
  const host = given === '' ? SERVERS[domainOf(address)] : given;
  // What was typed stays, and the owner adds the server to it.
  if (host === undefined || !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(host))
    throw new ConnectionError('key_missing');
  return { address, host, password };
}
/** Apple takes the name before the @ and, where that does not work, the whole address. */
export const namesFor = ({ address, host }: Entered): string[] =>
  host === ICLOUD && SERVERS[domainOf(address)] === ICLOUD
    ? [address.slice(0, address.lastIndexOf('@')), address]
    : [address];

type Role = 'inbox' | 'sent' | 'drafts' | 'bin' | 'spam' | 'all' | 'archive' | 'other';
const MARKS: Readonly<Record<string, Role>> = {
  ...{ '\\inbox': 'inbox', '\\sent': 'sent', '\\drafts': 'drafts' },
  ...{ '\\trash': 'bin', '\\junk': 'spam', '\\all': 'all', '\\archive': 'archive' },
};
/** For a server that marks none of them. */
const NAMES: readonly [RegExp, Role][] = [
  [/^inbox$/i, 'inbox'],
  [
    /^(?:sent(?: (?:messages|items|mail))?|gesendet(?:e (?:objekte|elemente))?|envoy[ée]s|enviados|inviata)$/i,
    'sent',
  ],
  [/^(?:drafts?|entw[üu]rfe|brouillons|borradores|bozze)$/i, 'drafts'],
  [
    /^(?:trash|bin|deleted (?:messages|items)|papierkorb|gel[öo]schte (?:objekte|elemente)|corbeille|papelera|cestino)$/i,
    'bin',
  ],
  [/^(?:junk(?: e-?mail)?|spam|bulk(?: mail)?|spamverdacht)$/i, 'spam'],
  [/^(?:archiv(?:es?|ed|i?o)?)$/i, 'archive'],
];
type Placed = Box & { role: Role };
function placed(all: readonly Box[]): Placed[] {
  const marked = all.map((b) => ({ ...b, role: b.marks.map((m) => MARKS[m]).find((r) => r !== undefined) }));
  const taken = new Set(marked.map((b) => b.role));
  return marked.map((b) => {
    const last = b.name.split(/[/.\\]/).at(-1) ?? '';
    const [, role = 'other'] = NAMES.find(([name, r]) => !taken.has(r) && name.test(last)) ?? [];
    return { ...b, role: b.role ?? role };
  });
}
const isRead = (b: Placed): boolean => ['inbox', 'sent', 'archive', 'other'].includes(b.role);
const ORDER: Partial<Record<Role, number>> = { inbox: 0, sent: 1 };
const inOrder = (all: readonly Placed[], order: Partial<Record<Role, number>>): Placed[] =>
  all.toSorted((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9));
/** Those in which a mail is looked for: the inbox and what was sent first. */
const readBoxes = (all: readonly Placed[]): Placed[] =>
  inOrder(all.filter(isRead), ORDER).slice(0, MOST_BOXES);
/**
 * All in which one that was moved can lie, however many there are. The bin comes early, as most of what is gone from the inbox
 * lies there, and the one that has a copy of everything comes last.
 */
const placesOf = (all: readonly Placed[]): Placed[] =>
  inOrder(
    all.filter((b) => b.role !== 'sent' && b.role !== 'drafts'),
    { inbox: 0, bin: 1, spam: 2, archive: 3, all: 10 },
  );

// -- Ids

interface Place {
  raw: string;
  validity: string;
  uid: number;
}
const to64 = (s: string): string => Buffer.from(s).toString('base64url');
const from64 = (s: string): string => Buffer.from(s, 'base64url').toString();
const idOf = (p: Place): string => `${to64(p.raw)}.${p.validity}.${p.uid}`;
const noMail = (): XinuError => new XinuError('not_found', 'there is no such mail in this account');
function placeIn(id: string): Place {
  const [, raw, validity, uid] = /^([\w-]{1,400})\.(\d{1,20})\.([1-9]\d{0,9})$/.exec(id) ?? [];
  if (raw === undefined || validity === undefined || uid === undefined) throw noMail();
  return { raw: from64(raw), validity, uid: Number(uid) };
}
/** A thread is called by its first mail: the first of `References`, or the one that is answered, or the mail itself. */
function threadIdOf(lines: readonly HeaderLine[], id: string): string {
  const root =
    idsIn(lines, 'references')[0] ?? idsIn(lines, 'in-reply-to')[0] ?? idsIn(lines, 'message-id')[0];
  return root === undefined ? `m.${id}` : `r.${to64(root)}`;
}

// -- Questions

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (at: number): string => {
  const d = new Date(at);
  return `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()] ?? ''}-${d.getUTCFullYear()}`;
};
/** Servers count days in a zone of their own, so one more is asked for and the time is looked at here. */
const sinceDay = (at: number): string => dayText(at - DAY);
/** Two that differ in the line of the reader alone. */
const reader = (address: string): Arg[] => ['OR', 'TO', { text: address }, 'CC', { text: address }];
function criteriaOf(q: MailQuery): Arg[] {
  const day = (s: string): string => dayText(Date.parse(`${s}T00:00:00Z`));
  return [
    ...(q.text === undefined ? [] : wordsOf(q.text).flatMap((w): Arg[] => ['TEXT', { text: w }])),
    ...(q.from === undefined ? [] : ['FROM', { text: q.from }]),
    ...(q.to === undefined ? [] : reader(q.to)),
    ...(q.subject === undefined ? [] : ['SUBJECT', { text: q.subject }]),
    ...(q.after === undefined ? [] : ['SINCE', day(q.after)]),
    ...(q.before === undefined ? [] : ['BEFORE', day(q.before)]),
    'UNDELETED',
  ];
}

const HEAD_FIELDS = [...new Set([...HEAD_LINES, ...LINK_LINES])];
const HEAD = [
  ...['UID', 'FLAGS', 'INTERNALDATE', 'RFC822.SIZE', 'BODYSTRUCTURE'],
  `BODY.PEEK[HEADER.FIELDS (${HEAD_FIELDS.join(' ')})]`,
];
const LINKS = ['UID', `BODY.PEEK[HEADER.FIELDS (${LINK_LINES.join(' ')})]`];
const bytesIn = (f: Fetched, of: RegExp): Buffer => {
  for (const [name, v] of f) if (of.test(name) && Buffer.isBuffer(v)) return v;
  return Buffer.alloc(0);
};
const uidOf = (f: Fetched): number => Number(f.get('uid') ?? 0);
const dateOf = (f: Fetched): number => {
  const v = f.get('internaldate');
  const at = Date.parse(
    (Buffer.isBuffer(v) ? v.toString('latin1') : '').trim().replace(/^(\d+)-(\w+)-/, '$1 $2 '),
  );
  return Number.isNaN(at) ? 0 : at;
};
/** The parts that are the text of the mail itself. */
const isText = (p: Part): boolean => p.name === '' && !p.isAttached && /^text\/(?:plain|html)$/.test(p.type);
const attachedIn = (f: Fetched, html: string | null = null): MailAttachment[] =>
  partsOf(f.get('bodystructure'))
    .filter((p) => !isText(p))
    .map((p) => ({
      ...{ id: p.section, name: p.name === '' ? nameless(p.type) : p.name },
      ...{ mediaType: p.type, size: sizeOf(p) },
      ...(isInlinePicture(p, html) ? { isInline: true as const } : {}),
    }));

function headOf(box: Placed, validity: string, f: Fetched): Head {
  const lines = linesOf(bytesIn(f, /^body\[header/));
  const flags = f.get('flags');
  const has = (flag: string): boolean =>
    Array.isArray(flags) && flags.some((x) => typeof x === 'string' && x.toLowerCase() === flag);
  const people = (name: string) => valuesOf(lines, name).flatMap(peopleIn);
  const [from = null] = people('from');
  const id = idOf({ raw: box.raw, validity, uid: uidOf(f) });
  const [messageId] = idsIn(lines, 'message-id');
  const date = dateOf(f);
  const size = f.get('rfc822.size');
  const rest = `${date} ${typeof size === 'string' ? size : ''}`;
  return {
    ...{ id, threadId: threadIdOf(lines, id), date },
    ...{ from, fromText: lineOf(decodedWords(valuesOf(lines, 'from')[0] ?? ''), 300) },
    ...{ to: people('to'), cc: people('cc'), replyTo: people('reply-to') },
    ...{ subject: subjectOf(valuesOf(lines, 'subject')[0] ?? ''), snippet: '' },
    hasAttachment: partsOf(f.get('bodystructure')).some((p) => !isText(p) && p.name !== ''),
    ...{ sent: box.role === 'sent', draft: box.role === 'drafts' || has('\\draft') },
    ...{ away: box.role === 'bin' || box.role === 'spam' || has('\\deleted'), spam: box.role === 'spam' },
    labels: [box.name],
    automatic: isAutomatic(lines, from),
    // No server but those of the two suites has been seen from inside yet, so nobody is taken for proved (rule 11).
    authenticated: disprovedIn(lines, from),
    ...(messageId === undefined
      ? { alike: `${digestOf(bytesIn(f, /^body\[header/))} ${rest}` }
      : { sameAs: `${messageId} ${rest}` }),
  };
}
const digestOf = (b: Buffer): string => createHash('sha256').update(b).digest('base64url');

type Work<T> = (s: Session, boxes: Placed[]) => Promise<T>;

export class Imap implements MailBackend {
  readonly id = 'imap';
  readonly #p: SessionParts;
  readonly #looks = new WeakMap<RecentLook, { session: Session; boxes: Placed[] }>();

  constructor(p: SessionParts) {
    this.#p = p;
  }

  /** One connection for one question. A line that breaks off is tried again, for nothing here changes anything. */
  async #at<T>(c: Credentials, work: Work<T>): Promise<T> {
    if (c instanceof RecentLook) return this.#duringLook(c, work);
    const entered = enteredIn(c);
    for (let n = 0; ; n += 1) {
      let s: Session | null = null;
      try {
        s = await this.#open(c, entered);
        return await work(s, placed(await s.boxes()));
      } catch (e) {
        const isBroken = e instanceof XinuError && (e.code === 'timeout' || e.code === 'tool_failed');
        if (!isBroken || c.signal?.aborted === true || e instanceof ConnectionError) throw e;
        const wait = AGAIN_MS[n];
        if (wait === undefined) throw new ConnectionError('server_unreachable');
        await this.#pause(wait, c.signal);
      } finally {
        s?.end();
      }
    }
  }
  /** The freshness check, sender pages and thread pages are successive questions on one read-only
   * connection. The look ends its signal on completion as well as on expiry or account pause. */
  async #duringLook<T>(look: RecentLook, work: Work<T>): Promise<T> {
    const known = this.#looks.get(look);
    if (known !== undefined) return work(known.session, known.boxes);
    const session = await this.#open(look, enteredIn(look));
    const end = (): void => {
      this.#looks.delete(look);
      session.end();
    };
    if (look.signal.aborted) {
      end();
      throw new XinuError('tool_failed', 'it was stopped');
    }
    look.signal.addEventListener('abort', end, { once: true });
    // Examine empty mailboxes only once. Leave the inbox selected for the first search.
    const boxes: Placed[] = [];
    for (const box of readBoxes(placed(await session.boxes())).reverse()) {
      const at = await opened(session, box);
      if (at !== null && at.count > 0) boxes.unshift(box);
    }
    this.#looks.set(look, { session, boxes });
    return work(session, boxes);
  }
  #open(c: Credentials, entered: Entered): Promise<Session> {
    return Session.open(this.#p, {
      ...(c instanceof RecentLook ? { beforeCommand: () => c.take() } : {}),
      ...{ host: entered.host, names: namesFor(entered), password: entered.password },
      ...(c.signal === undefined ? {} : { signal: c.signal }),
    });
  }
  #pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = (): void => {
        timer.cancel();
        reject(new XinuError('tool_failed', 'it was stopped'));
      };
      const timer = this.#p.clock.setTimer(ms, () => {
        signal?.removeEventListener('abort', end);
        resolve();
      });
      if (signal?.aborted === true) end();
      else signal?.addEventListener('abort', end, { once: true });
    });
  }

  /** The newest of these, in pieces, so that no line of a question gets too long. */
  async #heads(
    s: Session,
    box: Placed,
    at: Opened,
    uids: readonly number[],
    details?: Map<string, Fetched>,
  ): Promise<Head[]> {
    const out: Head[] = [];
    for (let n = 0; n < uids.length; n += PIECE)
      for (const f of await s.fetch(uids.slice(n, n + PIECE), HEAD)) {
        const h = headOf(box, at.validity, f);
        details?.set(h.id, f);
        out.push(h);
      }
    return newest(out);
  }
  /** The newest that match in one mailbox. One that another program has just taken away is no error. */
  async #found(
    s: Session,
    box: Placed,
    criteria: readonly Arg[],
    limit: number,
    details?: Map<string, Fetched>,
  ): Promise<Head[]> {
    const at = await opened(s, box);
    if (at === null || at.count === 0) return [];
    return this.#heads(s, box, at, (await s.search(criteria)).slice(-limit), details);
  }

  profile(c: Credentials): Promise<Profile> {
    const { address } = enteredIn(c);
    // The server knows no other address of the owner, and says none.
    return this.#at(c, () => Promise.resolve({ address, own: [address] }));
  }
  async *fromHeads(c: Credentials, from: string, since: number): AsyncGenerator<Head> {
    // SEARCH gives all matching UIDs. Take just the newest piece of headers in each mailbox at a time.
    const pending = new Map<string, { validity: string; uids: number[] }>();
    let first = true;
    do {
      const page = await this.#at(c, async (s, boxes) => {
        const heads: Head[] = [];
        for (const box of readBoxes(boxes)) {
          if (!first && !pending.has(box.raw)) continue;
          const at = await opened(s, box);
          if (at === null || at.count === 0) {
            pending.delete(box.raw);
            continue;
          }
          const left = pending.get(box.raw) ?? {
            validity: at.validity,
            uids: await s.search(['FROM', { text: from }, 'SINCE', sinceDay(since), 'UNDELETED']),
          };
          if (left.validity !== at.validity) throw noMail();
          const uids = left.uids.splice(-PIECE);
          if (left.uids.length === 0) pending.delete(box.raw);
          else pending.set(box.raw, left);
          if (uids.length > 0) heads.push(...(await this.#heads(s, box, at, uids)));
        }
        return once(newest(heads));
      });
      yield* page;
      first = false;
    } while (pending.size > 0);
  }
  search(c: Credentials, q: MailQuery, limit: number): Promise<Head[]> {
    return this.#at(c, async (s, boxes) => {
      const heads = await this.#matching(s, boxes, q, limit);
      return c instanceof RecentLook ? heads : this.#withSnippets(s, heads);
    });
  }
  files(c: Credentials, q: MailQuery, limit: number): Promise<Filed[]> {
    return this.#at(c, async (s, boxes) => {
      const heads = await this.#matching(s, boxes, { ...q, hasAttachment: true }, limit);
      const out: Filed[] = [];
      for (const [raw, inBox] of Map.groupBy(heads, (h) => placeIn(h.id).raw)) {
        await s.examine(raw);
        const uids = inBox.map((h) => placeIn(h.id).uid);
        const made = new Map((await s.fetch(uids, ['UID', 'BODYSTRUCTURE'])).map((f) => [uidOf(f), f]));
        for (const h of inBox) {
          const f = made.get(placeIn(h.id).uid);
          if (f !== undefined) out.push({ ...h, attachments: attachedIn(f) });
        }
      }
      return out.sort((a, b) => b.date - a.date);
    });
  }
  filed(c: Credentials, id: string): Promise<Filed> {
    return this.#at(c, async (s, boxes) => {
      const { box, f, validity } = await this.#one(s, boxes, placeIn(id), HEAD);
      return { ...headOf(box, validity, f), attachments: attachedIn(f) };
    });
  }
  async #matching(s: Session, boxes: readonly Placed[], q: MailQuery, limit: number): Promise<Head[]> {
    const { label, hasAttachment } = q;
    const wanted = label?.trim().toLowerCase();
    const among = readBoxes(boxes).filter((b) => wanted === undefined || b.name.toLowerCase() === wanted);
    const all: Head[] = [];
    for (const box of among) {
      const found = await this.#found(s, box, criteriaOf(q), hasAttachment === undefined ? limit : LOOKED_AT);
      all.push(
        ...found.filter((h) => !h.draft && !h.away && h.hasAttachment === (hasAttachment ?? h.hasAttachment)),
      );
    }
    return once(newest(all)).slice(0, limit);
  }
  /** The first words of each, for whoever looks through a list. */
  async #withSnippets(s: Session, heads: readonly Head[]): Promise<Head[]> {
    const out: Head[] = [];
    for (const [raw, inBox] of Map.groupBy(heads, (h) => placeIn(h.id).raw)) {
      await s.examine(raw);
      const uids = inBox.map((h) => placeIn(h.id).uid);
      const made = new Map((await s.fetch(uids, ['UID', 'BODYSTRUCTURE'])).map((f) => [uidOf(f), f]));
      const first = (h: Head): Part | undefined =>
        partsOf(made.get(placeIn(h.id).uid)?.get('bodystructure')).find(
          (p) => isText(p) && p.type === 'text/plain',
        );
      for (const [section, same] of Map.groupBy(inBox, (h) => first(h)?.section)) {
        if (section === undefined) {
          out.push(...same);
          continue;
        }
        const got = await s.fetch(
          same.map((h) => placeIn(h.id).uid),
          ['UID', `BODY.PEEK[${section}]<0.${SNIPPET_BYTES}>`],
        );
        const texts = new Map(got.map((f) => [uidOf(f), bytesIn(f, /^body\[/)]));
        for (const h of same) {
          const bytes = texts.get(placeIn(h.id).uid) ?? Buffer.alloc(0);
          const p = first(h);
          const text = decodedAs(unpacked(bytes, p?.encoding ?? ''), p?.charset);
          out.push({ ...h, snippet: lineOf(text, SNIPPET) });
        }
      }
    }
    return newest(out);
  }

  message(c: Credentials, id: string): Promise<Whole> {
    const place = placeIn(id);
    return this.#at(c, (s, boxes) => this.#whole(s, boxes, place));
  }
  originals(
    c: Credentials,
    ids: readonly string[],
    found: (id: string, m: Whole | null) => void,
  ): Promise<void> {
    const left = new Set(ids);
    return this.#at(c, async (s, boxes) => {
      for (const id of left) {
        found(id, await orGone(this.#whole(s, boxes, placeIn(id))));
        left.delete(id);
      }
    });
  }
  async #whole(s: Session, boxes: readonly Placed[], place: Place): Promise<Whole> {
    const { box, f, validity } = await this.#one(s, boxes, place, HEAD);
    const parts = partsOf(f.get('bodystructure'));
    const texts = parts.filter(isText);
    let cut = false;
    const textOf = async (type: string): Promise<string | null> => {
      const found = texts.filter((p) => p.type === type);
      if (found.length === 0) return null;
      const read: string[] = [];
      for (const p of found) {
        if (p.octets > MOST_TEXT) {
          cut = true;
          continue;
        }
        read.push(decodedAs(await dataOf(s, place.uid, p), p.charset));
      }
      return read.join(type === 'text/html' ? '<br>' : '\n');
    };
    const html = await textOf('text/html');
    const text = html === null ? await textOf('text/plain') : null;
    return this.#wholeOf(headOf(box, validity, f), f, { html, text, cut });
  }
  #wholeOf(head: Head, f: Fetched, body: Body): Whole {
    // Nobody vouches for a signature here, so there is never a safe way to leave one (R-632).
    const list = listOf(linesOf(bytesIn(f, /^body\[header/)), head, () => undefined);
    const internetId = head.sent ? linkedBy(linesOf(bytesIn(f, /^body\[header/))).id : null;
    return {
      ...head,
      ...(internetId ? { internetId } : {}),
      body,
      attachments: attachedIn(f, body.html),
      ...(list === null ? {} : { list }),
    };
  }
  /** The one mail that this id names, in the mailbox that is meant and in none that has its name by now. */
  async #one(
    s: Session,
    boxes: readonly Placed[],
    place: Place,
    what: readonly string[],
  ): Promise<{ box: Placed; f: Fetched; validity: string }> {
    const box = boxes.find((b) => b.raw === place.raw);
    const at = box === undefined ? null : await opened(s, box);
    if (box === undefined || at?.validity !== place.validity) throw noMail();
    const f = (await s.fetch([place.uid], what)).find((x) => uidOf(x) === place.uid);
    if (f === undefined) throw noMail();
    return { box, f, validity: at.validity };
  }
  thread(c: Credentials, id: string, limit: number, before?: string): Promise<Whole[]> {
    if (id.startsWith('m.')) return this.message(c, id.slice(2)).then((w) => [w]);
    const root = /^r\.([\w-]{1,1500})$/.exec(id)?.[1];
    if (root === undefined || `<${from64(root)}>`.replace(MESSAGE_ID, '') !== '')
      return Promise.reject(noMail());
    const text = from64(root);
    const names = (name: string): Arg[] => ['HEADER', name, { text }];
    const criteria: Arg[] = [
      ...['OR', ...names('Message-ID'), 'OR', ...names('References'), ...names('In-Reply-To')],
      'UNDELETED',
    ];
    return this.#at(c, async (s, boxes) => {
      const all: Head[] = [];
      const details = c instanceof RecentLook ? new Map<string, Fetched>() : undefined;
      for (const box of readBoxes(boxes))
        all.push(...(await this.#found(s, box, criteria, LOOKED_AT, details)));
      // A server finds a part of an id as well, and a mail can name this one and belong to another thread.
      const own = once(newest(all.filter((h) => h.threadId === id && !h.draft && !h.away)));
      if (own.length === 0) throw noMail();
      const page = threadPage(own.toReversed(), limit, before);
      if (details !== undefined) return this.#waitingPage(s, boxes, page, details);
      const out: Whole[] = [];
      for (const h of page) {
        const m = await orGone(this.#whole(s, boxes, placeIn(h.id)));
        if (m !== null) out.push(m);
      }
      return out;
    });
  }
  /** Use the headers and structure we just read. Fetch short texts with the same part number
   * together, matching by UID even when a server answers out of order or a mail has gone. */
  async #waitingPage(
    s: Session,
    boxes: Placed[],
    page: Head[],
    details: Map<string, Fetched>,
  ): Promise<Whole[]> {
    const out = new Map<string, Whole>();
    for (const [raw, heads] of Map.groupBy(page, (h) => placeIn(h.id).raw)) {
      const at = await s.examine(raw);
      const simple: { h: Head; f: Fetched; part: Part; uid: number }[] = [];
      for (const h of heads) {
        const place = placeIn(h.id);
        if (at.validity !== place.validity) throw noMail();
        const f = details.get(h.id);
        const [part, ...more] = partsOf(f?.get('bodystructure')).filter(isText);
        if (
          f !== undefined &&
          part !== undefined &&
          more.length === 0 &&
          part.octets <= MOST_TEXT / heads.length
        ) {
          simple.push({ h, f, part, uid: place.uid });
        } else {
          const m = await orGone(this.#whole(s, boxes, place));
          if (m !== null) out.set(h.id, m);
        }
      }
      for (const [section, same] of Map.groupBy(simple, (m) => m.part.section)) {
        const bodies = await s.fetch(
          same.map((m) => m.uid),
          ['UID', `BODY.PEEK[${section}]`],
        );
        const byUid = new Map(bodies.map((f) => [uidOf(f), f]));
        for (const { h, f, part, uid } of same) {
          const data = byUid.get(uid);
          if (data === undefined) continue;
          const words = decodedAs(unpacked(bytesIn(data, /^body\[/), part.encoding), part.charset);
          const html = part.type === 'text/html';
          out.set(
            h.id,
            this.#wholeOf(h, f, { html: html ? words : null, text: html ? null : words, cut: false }),
          );
        }
      }
    }
    return page.flatMap((h) => out.get(h.id) ?? []);
  }
  attachment(c: Credentials, messageId: string, id: string, maxBytes: number): Promise<Uint8Array> {
    const place = placeIn(messageId);
    return this.#at(c, async (s, boxes) => {
      const { f } = await this.#one(s, boxes, place, ['UID', 'BODYSTRUCTURE']);
      const part = partsOf(f.get('bodystructure')).find((p) => p.section === id);
      if (part === undefined) throw new XinuError('not_found', 'this mail has no such file');
      const tooLarge = (): XinuError => new XinuError('unsupported', 'this file is too large');
      if (sizeOf(part) > maxBytes) throw tooLarge();
      const data = await dataOf(s, place.uid, part);
      if (data.length > maxBytes) throw tooLarge();
      return data;
    });
  }

  async *sentHeads(c: Credentials, since: number, limit: number): AsyncGenerator<Head> {
    yield* await this.#sent(c, [], since, limit);
  }
  sentTo(c: Credentials, address: string, since: number, limit: number): Promise<Head[]> {
    return this.#sent(c, reader(address), since, limit);
  }
  #sent(c: Credentials, criteria: readonly Arg[], since: number, limit: number): Promise<Head[]> {
    return this.#at(c, async (s, boxes) => {
      const box = boxes.find((b) => b.role === 'sent');
      if (box === undefined) return [];
      const found = await this.#found(s, box, [...criteria, 'SINCE', sinceDay(since), 'UNDELETED'], limit);
      return found.filter((h) => h.date >= since);
    });
  }
  sentCount(c: Credentials, since: number, most: number): Promise<number> {
    return this.#at(c, async (s, boxes) => {
      const box = boxes.find((b) => b.role === 'sent');
      if (box === undefined || (await opened(s, box)) === null) return 0;
      return Math.min(most, (await s.search(['SINCE', dayText(since)])).length);
    });
  }
  standing(c: Credentials, id: string): Promise<Standing> {
    const place = placeIn(id);
    return this.#at(c, async (s, boxes) => {
      const { box, f, validity } = await this.#one(s, boxes, place, HEAD);
      const { from, subject, threadId, draft, away } = headOf(box, validity, f);
      const { role } = box;
      const isThere = role === 'bin' || (!away && (role === 'inbox' || role === 'archive'));
      return {
        ...{ from, subject, threadId, draft },
        place: isThere ? role : 'elsewhere',
        // It has mailboxes and no labels.
        labels: [],
      };
    });
  }
  /**
   * Moves one mail between the inbox, the archive and the Trash, and gives its new id, or null when the server does not say it. It is
   * asked once. `EffectNotApplied` when the server has said no, or was never asked.
   */
  async moveTo(c: Credentials, id: string, to: 'inbox' | 'archive' | 'bin'): Promise<string | null> {
    const place = placeIn(id);
    const s = await beforeIt(() => this.#open(c, enteredIn(c)));
    try {
      const box = await beforeIt(async () => {
        const found = placed(await s.boxes()).find((b) => b.role === to);
        if (found === undefined)
          throw new XinuError('not_found', `this mailbox has no ${to === 'bin' ? 'Trash' : to}`);
        return found;
      });
      const at = await s.move(place.raw, place.validity, place.uid, box.raw);
      return at === null ? null : idOf({ raw: box.raw, ...at });
    } catch (e) {
      if (!(e instanceof ImapNo)) throw e;
      throw Object.assign(new EffectNotApplied('the mail service does not move this mail'), { cause: e });
    } finally {
      s.end();
    }
  }
  linked(c: Credentials, id: string): Promise<Linked> {
    const place = placeIn(id);
    return this.#at(c, async (s, boxes) => {
      const { f } = await this.#one(s, boxes, place, LINKS);
      return linkedBy(linesOf(bytesIn(f, /^body\[header/)));
    });
  }
  sentBy(c: Credentials, mark: string, since: number): Promise<Pick<Head, 'id' | 'threadId'> | null> {
    return this.#at(c, async (s, boxes) => {
      const box = boxes.find((b) => b.role === 'sent');
      const at = box === undefined ? null : await opened(s, box);
      if (box === undefined || at === null || at.count === 0) return null;
      const uids = await s.search(['HEADER', 'Message-ID', { text: `${mark}@` }, 'SINCE', sinceDay(since)]);
      for (const f of await s.fetch(uids.slice(-PIECE), LINKS)) {
        const lines = linesOf(bytesIn(f, /^body\[header/));
        const id = idOf({ raw: box.raw, validity: at.validity, uid: uidOf(f) });
        if (isMarked(lines, mark)) return { id, threadId: threadIdOf(lines, id) };
      }
      return null;
    });
  }
  /**
   * Puts the copy of a mail that has gone out where the server keeps what was sent. It is asked once: a copy too few is
   * better than two. False when there is no such mailbox.
   */
  async fileSent(c: Credentials, raw: Buffer): Promise<boolean> {
    const entered = enteredIn(c);
    const s = await this.#open(c, entered);
    try {
      const box = placed(await s.boxes()).find((b) => b.role === 'sent');
      if (box === undefined) return false;
      await s.addSent(box.raw, raw);
      return true;
    } finally {
      s.end();
    }
  }
  /** No retry after a lost answer. Prefer SPECIAL-USE, never guess between two folders. */
  async fileDraft(c: Credentials, raw: Buffer, check: () => void): Promise<boolean> {
    const s = await this.#open(c, enteredIn(c));
    try {
      const boxes = placed(await s.boxes()).filter((b) => b.role === 'drafts');
      const [box] = boxes;
      if (!box || boxes.length !== 1) return false;
      // A folder such as Shared/Drafts is not evidence of a private destination.
      if (!box.marks.includes('\\drafts') && /[/.\\]/.test(box.name.replace(/^inbox[/.\\]/i, '')))
        return false;
      check();
      await s.addDraft(box.raw, raw);
      return true;
    } finally {
      s.end();
    }
  }
  newestFrom(c: Credentials, address: string, since: number): Promise<Head | null> {
    return this.#at(c, async (s, boxes) => {
      const all: Head[] = [];
      const criteria: Arg[] = ['FROM', { text: address }, 'SINCE', sinceDay(since), 'UNDELETED'];
      for (const box of readBoxes(boxes))
        if (box.role !== 'sent') all.push(...(await this.#found(s, box, criteria, 5)));
      return newest(all).find((h) => h.from?.handle.value === address && h.date >= since) ?? null;
    });
  }
  newestInInbox(c: Credentials): Promise<Head | null> {
    return this.#at(c, async (s, boxes) => {
      const box = inboxOf(boxes);
      const at = await s.examine(box.raw);
      if (at.count === 0) return null;
      const [f] = await s.fetch('*', HEAD);
      return f === undefined ? null : headOf(box, at.validity, f);
    });
  }
  /** A mail server keeps none. */
  signature(): Promise<null> {
    return Promise.resolve(null);
  }

  position(c: Credentials): Promise<string> {
    return this.#at(c, async (s, boxes) => {
      const at = await s.examine(inboxOf(boxes).raw);
      return `${at.validity}.${at.next ?? ((await s.search(['ALL'])).at(-1) ?? 0) + 1}`;
    });
  }
  changes(c: Credentials, position: string): Promise<Changes> {
    const [, validity, from] = /^(\d{1,20})\.(\d{1,10})$/.exec(position) ?? [];
    if (validity === undefined || from === undefined) return Promise.resolve({ lost: true });
    return this.#at(c, async (s, boxes): Promise<Changes> => {
      const box = inboxOf(boxes);
      const at = await s.examine(box.raw);
      // The server has numbered its mails anew, and the old numbers mean nothing.
      if (at.validity !== validity) return { lost: true };
      const first = Number(from);
      if (at.next !== null && at.next <= first) return { lost: false, ids: [], position };
      // `n:*` gives the last mail also when its number is smaller.
      const uids = (await s.search(['UID', `${first}:*`])).filter((n) => n >= first);
      if (uids.length > MOST_CHANGES) return { lost: true };
      const next = Math.max(first, at.next ?? 0, (uids.at(-1) ?? 0) + 1);
      const ids = uids.map((uid) => idOf({ raw: box.raw, validity, uid }));
      return { lost: false, ids, position: `${validity}.${next}` };
    });
  }
  inboxSince(c: Credentials, since: number, limit: number): Promise<{ ids: string[]; all: boolean }> {
    return this.#at(c, async (s, boxes) => {
      const box = inboxOf(boxes);
      const { validity, count } = await s.examine(box.raw);
      const uids = count === 0 ? [] : await s.search(['SINCE', sinceDay(since)]);
      const late: number[] = [];
      // From the newest on, and no further than to the first that is one too many.
      for (let end = uids.length; end > 0 && late.length <= limit; end -= PIECE) {
        const some = uids.slice(Math.max(0, end - PIECE), end);
        const got = await s.fetch(some, ['UID', 'INTERNALDATE']);
        late.push(
          ...got
            .filter((f) => dateOf(f) >= since)
            .map(uidOf)
            .sort((a, b) => b - a),
        );
      }
      const ids = late.slice(0, limit).map((uid) => idOf({ raw: box.raw, validity, uid }));
      return { ids, all: late.length <= limit };
    });
  }
  moved(c: Credentials, all: readonly Lost[], found: Found): Promise<boolean> {
    // A line that breaks off is tried again, and what was found by then is not looked for once more.
    const left = new Set(all);
    return this.#at(c, async (s, boxes) => {
      let isWhole = true;
      for (const box of placesOf(boxes)) {
        if (left.size === 0) return true;
        const heads = await this.#cameAt(s, box, new Set([...left].map((l) => l.date)));
        // One that the server does not show can hold any of them.
        if (heads === null) isWhole = false;
        for (const which of left) {
          for (const h of heads ?? []) {
            if (h.draft || h.date !== which.date || !which.isIt(h)) continue;
            if (h.away) continue;
            const m = await orGone(this.#whole(s, boxes, placeIn(h.id)));
            if (m === null) isWhole = false;
            else if (!m.away && !m.draft) {
              found(which, m);
              // Without an id another candidate in this very folder can be the better match.
              if (h.sameAs !== undefined) {
                left.delete(which);
                break;
              }
            }
          }
        }
      }
      return isWhole;
    });
  }
  /** What came into this folder at one of these times. Null when the server does not show it. */
  async #cameAt(s: Session, box: Placed, dates: ReadonlySet<number>): Promise<Head[] | null> {
    try {
      const at = await s.examine(box.raw);
      return at.count === 0 ? [] : await this.#heads(s, box, at, await ofTimes(s, box, dates));
    } catch (e) {
      if (e instanceof ImapNo) return null;
      throw e;
    }
  }
}
/** The numbers of the mails in the open folder that came at one of these times. */
async function ofTimes(s: Session, box: Placed, dates: ReadonlySet<number>): Promise<number[]> {
  // What is marked as deleted lies in its folder as if it were not there. In the bin it is what it is.
  const alive: Arg[] = box.role === 'bin' ? [] : ['UNDELETED'];
  const uids = new Set<number>();
  // A day more on both sides, as servers count days in a zone of their own.
  for (const day of Map.groupBy(dates, dayText).values()) {
    const [date = 0] = day;
    for (const uid of await s.search(['SINCE', sinceDay(date), 'BEFORE', dayText(date + 2 * DAY), ...alive]))
      uids.add(uid);
  }
  const all = [...uids];
  const same: number[] = [];
  // The time alone first, as whole heads of three days are much for a question right before the work.
  for (let n = 0; n < all.length; n += PIECE)
    for (const f of await s.fetch(all.slice(n, n + PIECE), ['UID', 'INTERNALDATE']))
      if (dates.has(dateOf(f))) same.push(uidOf(f));
  return same;
}

const newest = (all: readonly Head[]): Head[] => all.toSorted((a, b) => b.date - a.date);
/**
 * Whoever writes to themself has the mail twice, and the one that was sent counts. A stranger can give a mail the id of one
 * that they got, so the id alone hides nothing.
 */
function once(all: readonly Head[]): Head[] {
  const keyOf = (h: Head): string =>
    JSON.stringify([h.sameAs?.split(' ')[0] ?? h.id, h.from?.handle.value ?? null, h.subject]);
  const sent = new Set(all.filter((h) => h.sent).map(keyOf));
  return all.filter((h) => h.sent || !sent.has(keyOf(h)));
}
const inboxOf = (boxes: readonly Placed[]): Placed =>
  boxes.find((b) => b.role === 'inbox') ?? { raw: 'INBOX', name: 'INBOX', marks: [], role: 'inbox' };
async function opened(s: Session, box: Placed): Promise<Opened | null> {
  try {
    return await s.examine(box.raw);
  } catch (e) {
    if (e instanceof ImapNo) return null;
    throw e;
  }
}
/** Null for one that another program has just taken away. */
async function orGone(work: Promise<Whole>): Promise<Whole | null> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return null;
    throw e;
  }
}
async function dataOf(s: Session, uid: number, p: Part): Promise<Buffer> {
  const [f] = await s.fetch([uid], ['UID', `BODY.PEEK[${p.section}]`]);
  if (f === undefined) throw noMail();
  return unpacked(bytesIn(f, /^body\[/), p.encoding);
}
