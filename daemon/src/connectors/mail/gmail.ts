import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { pageIn } from '../shared/api-reader.ts';
import {
  type MailClient,
  type Provider,
  ProviderRefused,
  type Refusal,
  eachOf,
  idIn,
  listIn,
  namesIn,
  objectIn,
  textIn,
} from './client.ts';
import {
  HEAD_LINES,
  type HeaderLine,
  LINK_LINES,
  MARK_LINE,
  decodedAs,
  decodedWords,
  fileNameOf,
  isAutomatic,
  isInlinePicture,
  isMarked,
  lineOf,
  linkedBy,
  peopleIn,
  provedBy,
  saidByGoogle,
  subjectOf,
  valuesOf,
} from './headers.ts';
import { listOf } from './leave.ts';
import { threadPage } from './thread-page.ts';
import type {
  Body,
  Changes,
  Filed,
  Head,
  Linked,
  MailAttachment,
  MailBackend,
  MailQuery,
  Profile,
  Standing,
  Whole,
} from './types.ts';

// The Gmail API as Google publishes it. Its reading scope takes in the messages, the history and the addresses to send as.

const ME = '/gmail/v1/users/me';
const PAGE = 100;
/** Google counts what a question costs, and a mail costs five of 250 a second. */
const AT_ONCE = 8;
const MOST_PAGES = 50;
const MOST_CHANGES = 2000;
/** Looked through for one that was sent by a send of ours. */
const MOST_SENT = 500;
/** Of the text of one mail. */
const MOST_TEXT = 3 * 1024 * 1024;
const SNIPPET = 300;
/** All of a part but its bytes, so that no text comes along. Deeper than so many parts inside of parts lies no file. */
const DEPTH = 6;
const PART = 'partId,mimeType,filename,headers,body(attachmentId,size)';
const PARTS = Array.from({ length: DEPTH }).reduce<string>((inner) => `${PART},parts(${inner})`, PART);
const FACTS = `id,threadId,labelIds,internalDate,snippet,payload(${PARTS})`;

export const GMAIL: Provider = {
  origin: 'https://gmail.googleapis.com',
  headers: {},
  codesIn(body) {
    const error = objectIn(isRecord(body) ? body : undefined, 'error');
    const reasons = [...listIn(error, 'errors'), ...listIn(error, 'details')].map((e) => textIn(e, 'reason'));
    return [textIn(error, 'status'), ...reasons].filter(Boolean).map((c) => c.toLowerCase());
  },
  meaning({ status, codes }: Refusal) {
    const has = (code: RegExp): boolean => codes.some((c) => code.test(c));
    if (status === 403 && has(/ratelimitexceeded|rate_limit_exceeded|quotaexceeded|resource_exhausted/))
      return { again: true };
    // The owner's own project has not switched the program of Gmail on.
    if (status === 403 && has(/accessnotconfigured|service_disabled/)) return { reason: 'setup_incomplete' };
    // An administrator of the organisation has closed it for programs.
    if (status === 403 && has(/domainpolicy/)) return { reason: 'admin_must_approve' };
    // An account at Google whose owner has no mailbox there.
    if (status === 400 && has(/failedprecondition|failed_precondition/)) return { reason: 'not_supported' };
    return null;
  },
};
const isRecord = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What lies in the Trash can still have the label of the inbox. */
function placeOf(labels: readonly string[], away: boolean): Standing['place'] {
  if (away) return labels.includes('TRASH') ? 'bin' : 'elsewhere';
  return labels.includes('INBOX') ? 'inbox' : 'archive';
}

export class Gmail implements MailBackend {
  readonly id = 'gmail';
  readonly #client: Pick<MailClient, 'json'>;

  constructor(client: Pick<MailClient, 'json'>) {
    this.#client = client;
  }

  async profile(c: Credentials): Promise<Profile> {
    const [me, as] = await Promise.all([
      this.#client.json(c, `${ME}/profile`),
      this.#client.json(c, `${ME}/settings/sendAs`),
    ]);
    const address = textIn(me, 'emailAddress');
    const all = listIn(as, 'sendAs');
    const own = all.map((s) => textIn(s, 'sendAsEmail'));
    const name = textIn(
      all.find((s) => textIn(s, 'sendAsEmail').toLowerCase() === address.toLowerCase()),
      'displayName',
    );
    return {
      ...{ address, own: [...new Set([address, ...own])].filter(Boolean) },
      ...(name === '' ? {} : { name }),
    };
  }

  search(c: Credentials, q: MailQuery, limit: number): Promise<Head[]> {
    return this.#found(c, { q: queryOf(q) }, limit);
  }
  async *fromHeads(c: Credentials, from: string, since: number): AsyncGenerator<Head> {
    for await (const ids of this.#pages(
      c,
      { q: `${queryOf({ from })} after:${Math.floor(since / 1000)}` },
      AT_ONCE,
    ))
      yield* await this.#heads(c, ids);
  }
  async #found(c: Credentials, query: Record<string, string>, limit: number): Promise<Head[]> {
    return this.#heads(c, await this.#ids(c, query, limit));
  }
  async files(c: Credentials, q: MailQuery, limit: number): Promise<Filed[]> {
    const ids = await this.#ids(c, { q: queryOf({ ...q, hasAttachment: true }, orNamed) }, limit);
    const all = await eachOf(ids, AT_ONCE, (id) => orGone(this.filed(c, id)));
    return all.filter((m) => m !== null);
  }
  async filed(c: Credentials, id: string): Promise<Filed> {
    const query = { format: 'full', fields: FACTS };
    const m = await this.#client.json(c, `${ME}/messages/${idIn(id)}`, query);
    const parts = partsOf(objectIn(m, 'payload'));
    return { ...headOf(m), attachments: parts.filter((p) => !isText(p)).flatMap((p) => listed(p)) };
  }
  async #ids(c: Credentials, query: Record<string, string>, limit: number): Promise<string[]> {
    const ids: string[] = [];
    for await (const page of this.#pages(c, query, limit)) {
      ids.push(...page);
      if (ids.length >= limit) break;
    }
    return ids.slice(0, limit);
  }
  /** The ids of what a question finds, newest first. A page may be short, or empty, and still have one behind it. */
  async *#pages(c: Credentials, query: Record<string, string>, limit: number): AsyncGenerator<string[]> {
    let pageToken: string | undefined;
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const page = await this.#client.json(c, `${ME}/messages`, {
        ...query,
        ...{ maxResults: Math.min(limit, PAGE), pageToken },
      });
      yield listIn(page, 'messages').map((m) => textIn(m, 'id'));
      pageToken = textIn(page, 'nextPageToken') || undefined;
      if (pageToken === undefined) return;
    }
    throw new XinuError('provider_error', 'Google returned only part of the mail list.');
  }
  /** One that was deleted since it was found is left out. */
  async #heads(c: Credentials, ids: readonly string[]): Promise<Head[]> {
    const all = await eachOf(ids, AT_ONCE, (id) =>
      orGone(
        this.#client.json(c, `${ME}/messages/${idIn(id)}`, {
          ...{ format: 'metadata', metadataHeaders: HEAD_LINES },
        }),
      ),
    );
    return all.flatMap((m) => (m === null ? [] : [headOf(m)]));
  }

  async message(c: Credentials, id: string): Promise<Whole> {
    const w = await this.#read(c, id);
    // Google writes the owner's own labels as ids, and whoever asks for one knows its name.
    if (!w.labels.some((l) => OWN_LABEL.test(l))) return w;
    const { names } = await this.labels(c);
    return { ...w, labels: w.labels.map((l) => names.get(l) ?? l) };
  }
  async #read(c: Credentials, id: string): Promise<Whole> {
    return this.#whole(c, await this.#client.json(c, `${ME}/messages/${idIn(id)}`, { format: 'full' }));
  }
  async standing(c: Credentials, id: string): Promise<Standing> {
    const [m, { names, ids }] = await Promise.all([
      this.#client.json(c, `${ME}/messages/${idIn(id)}`, {
        ...{ format: 'metadata', metadataHeaders: HEAD_LINES },
      }),
      this.labels(c),
    ]);
    if (namesIn(m, 'labelIds') === null)
      throw new XinuError('outcome_unknown', 'the mail service did not show the labels');
    const { from, subject, threadId, draft, away, labels } = headOf(m);
    return {
      ...{ from, subject, threadId, draft },
      place: placeOf(labels, away),
      ...(ids === null || labels.some((l) => OWN_LABEL.test(l) && !names.has(l))
        ? { labels: null }
        : { labels: labels.flatMap((l) => names.get(l) ?? []), labelIds: ids }),
    };
  }
  /** A partial directory can supply names for display, but only an unambiguous one can prove a change. */
  async labels(c: Credentials): Promise<{ names: Map<string, string>; ids: Map<string, string> | null }> {
    const { items, isWhole } = pageIn(await this.#client.json(c, `${ME}/labels`), 'labels');
    const names = new Map<string, string>();
    const ids = new Map<string, string>();
    let complete = isWhole;
    for (const item of items) {
      const type = textIn(item, 'type');
      if (type === 'system') continue;
      const id = textIn(item, 'id');
      const name = textIn(item, 'name');
      const key = name.toLowerCase();
      if (type !== 'user' || !id.trim() || !name.trim() || names.has(id) || ids.has(key)) {
        complete = false;
        continue;
      }
      names.set(id, name);
      ids.set(key, id);
    }
    return { names, ids: complete ? ids : null };
  }
  async thread(c: Credentials, id: string, limit: number, before?: string): Promise<Whole[]> {
    // First who stands in it, so that the texts of a thread of hundreds are not read for the last twenty.
    const all = listIn(
      await this.#client.json(c, `${ME}/threads/${idIn(id)}`, { format: 'minimal' }),
      'messages',
    )
      .filter((m) => !labelsIn(m).some((l) => l === 'DRAFT' || l === 'TRASH' || l === 'SPAM'))
      .map((m) => ({ id: textIn(m, 'id'), at: Number(textIn(m, 'internalDate')) }))
      .sort((a, b) => a.at - b.at);
    const read = await eachOf(threadPage(all, limit, before), AT_ONCE, (m) => orGone(this.#read(c, m.id)));
    return read.filter((m) => m !== null);
  }
  async #whole(c: Credentials, m: JsonObject): Promise<Whole> {
    const id = textIn(m, 'id');
    const parts = partsOf(objectIn(m, 'payload'));
    const texts = parts.filter(isText);
    let cut = false;
    const textOf = async (type: string): Promise<string | null> => {
      const found = texts.filter((p) => p.type === type);
      if (found.length === 0) return null;
      const read: string[] = [];
      for (const p of found) {
        if (p.size > MOST_TEXT) {
          cut = true;
          continue;
        }
        // A long text is not in the answer and has an id of its own.
        read.push(decodedAs(await this.#dataOf(c, id, p, MOST_TEXT), p.charset));
      }
      return read.join(type === 'text/html' ? '<br>' : '\n');
    };
    // One after the other: the plain form is there for a mail that has no page.
    const html = await textOf('text/html');
    const body: Body = { html, text: html === null ? await textOf('text/plain') : null, cut };
    const head = headOf(m);
    const lines = linesIn(objectIn(m, 'payload'));
    const list = listOf(lines, head, saidByGoogle);
    const internetId = head.sent ? linkedBy(lines).id : null;
    return {
      ...head,
      ...(internetId ? { internetId } : {}),
      body: { ...body, cut },
      ...(list === null ? {} : { list }),
      attachments: parts.filter((p) => !texts.includes(p)).flatMap((p) => listed(p, html)),
    };
  }

  /** Google gives a file another id at every look, so it is named by its place in the mail and looked up again. */
  async attachment(c: Credentials, messageId: string, id: string, maxBytes: number): Promise<Uint8Array> {
    const m = await this.#client.json(c, `${ME}/messages/${idIn(messageId)}`, { format: 'full' });
    const part = partsOf(objectIn(m, 'payload')).find((p) => p.partId === id);
    if (part === undefined) throw new XinuError('not_found', 'this mail has no such file');
    return this.#dataOf(c, messageId, part, maxBytes);
  }
  async #dataOf(c: Credentials, messageId: string, p: Part, maxBytes: number): Promise<Uint8Array> {
    const tooLarge = (): XinuError => new XinuError('unsupported', 'this file is too large');
    if (p.size > maxBytes) throw tooLarge();
    if (p.data !== '' || p.id === '') return from64(p.data);
    const got = await this.#client.json(c, `${ME}/messages/${idIn(messageId)}/attachments/${idIn(p.id)}`);
    const data = from64(textIn(got, 'data'));
    if (data.length > maxBytes) throw tooLarge();
    return data;
  }

  async *sentHeads(c: Credentials, since: number, limit: number): AsyncGenerator<Head> {
    const query = { labelIds: 'SENT', q: `after:${Math.floor(since / 1000)}` };
    let left = limit;
    for await (const ids of this.#pages(c, query, limit)) {
      for (let at = 0; at < ids.length && left > 0; at += AT_ONCE)
        for (const h of await this.#heads(c, ids.slice(at, at + AT_ONCE))) if (left-- > 0) yield h;
      if (left <= 0) return;
    }
  }
  sentTo(c: Credentials, address: string, since: number, limit: number): Promise<Head[]> {
    const q = `to:${quoted(address)} after:${Math.floor(since / 1000)}`;
    return this.#found(c, { labelIds: 'SENT', q }, limit);
  }
  async sentCount(c: Credentials, since: number, most: number): Promise<number> {
    let n = 0;
    const query = { labelIds: 'SENT', q: `after:${Math.floor(since / 1000)}` };
    for await (const page of this.#pages(c, query, most)) if ((n += page.length) >= most) return most;
    return n;
  }
  async linked(c: Credentials, id: string): Promise<Linked> {
    const query = { format: 'metadata', metadataHeaders: LINK_LINES };
    return linkedBy(
      linesIn(objectIn(await this.#client.json(c, `${ME}/messages/${idIn(id)}`, query), 'payload')),
    );
  }
  async sentBy(c: Credentials, mark: string, since: number): Promise<Pick<Head, 'id' | 'threadId'> | null> {
    const query = { labelIds: 'SENT', q: `after:${Math.floor(since / 1000)}` };
    const lines = { format: 'metadata', metadataHeaders: ['Message-ID', MARK_LINE] };
    let left = MOST_SENT;
    // Google may write a `Message-ID` of its own, by which nothing is found. So the lines of each are looked at.
    for await (const ids of this.#pages(c, query, PAGE))
      for (let at = 0; at < ids.length; at += AT_ONCE) {
        if ((left -= AT_ONCE) < 0) return null;
        const some = ids.slice(at, at + AT_ONCE);
        const read = await eachOf(some, AT_ONCE, (id) =>
          orGone(this.#client.json(c, `${ME}/messages/${idIn(id)}`, lines)),
        );
        const m = read.find((x) => x !== null && isMarked(linesIn(objectIn(x, 'payload')), mark));
        if (m !== undefined && m !== null) return { id: textIn(m, 'id'), threadId: textIn(m, 'threadId') };
      }
    return null;
  }
  async newestFrom(c: Credentials, address: string, since: number): Promise<Head | null> {
    const q = `from:${quoted(address)} -in:sent after:${Math.floor(since / 1000)}`;
    return (await this.#found(c, { q }, 5)).find((h) => h.from?.handle.value === address) ?? null;
  }
  async newestInInbox(c: Credentials): Promise<Head | null> {
    return (await this.#found(c, { labelIds: 'INBOX' }, 1))[0] ?? null;
  }
  async signature(c: Credentials, address: string): Promise<string | null> {
    const all = listIn(await this.#client.json(c, `${ME}/settings/sendAs`), 'sendAs');
    const own =
      all.find((s) => textIn(s, 'sendAsEmail').toLowerCase() === address.toLowerCase()) ??
      all.find((s) => s['isDefault'] === true);
    return textIn(own, 'signature') || null;
  }

  async position(c: Credentials): Promise<string> {
    return textIn(await this.#client.json(c, `${ME}/profile`), 'historyId');
  }
  async changes(c: Credentials, position: string): Promise<Changes> {
    if (!/^\d{1,30}$/.test(position)) return { lost: true };
    const ids = new Set<string>();
    let [pageToken, now] = [undefined as string | undefined, position];
    for (let n = 0; n < MOST_PAGES; n += 1) {
      let page: JsonObject;
      try {
        page = await this.#client.json(c, `${ME}/history`, {
          ...{
            startHistoryId: position,
            historyTypes: 'messageAdded',
            labelId: 'INBOX',
            maxResults: 500,
            pageToken,
          },
        });
      } catch (e) {
        // Google keeps the history for about a week, and says that there is none for a number before that.
        if (e instanceof XinuError && e.code === 'not_found') return { lost: true };
        throw e;
      }
      for (const h of listIn(page, 'history'))
        for (const added of listIn(h, 'messagesAdded')) {
          const m = objectIn(added, 'message');
          if (m !== undefined && labelsIn(m).includes('INBOX')) ids.add(textIn(m, 'id'));
        }
      now = textIn(page, 'historyId') || now;
      pageToken = textIn(page, 'nextPageToken') || undefined;
      if (pageToken === undefined) return { lost: false, ids: [...ids], position: now };
      if (ids.size > MOST_CHANGES) break;
    }
    // More than anybody works through one by one: it is listed by its time instead.
    return { lost: true };
  }
  async inboxSince(c: Credentials, since: number, limit: number): Promise<{ ids: string[]; all: boolean }> {
    const ids: string[] = [];
    const query = { labelIds: 'INBOX', q: `after:${Math.floor(since / 1000)}` };
    for await (const page of this.#pages(c, query, limit)) {
      ids.push(...page);
      if (ids.length > limit) return { ids: ids.slice(0, limit), all: false };
    }
    return { ids, all: true };
  }
}

/** Null for what somebody has deleted between two questions. */
async function orGone<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return null;
    if (e instanceof ProviderRefused && e.status === 410) return null;
    throw e;
  }
}

/** A value as the search of Gmail takes it: one word, or several in quotes, so that nothing in it is a command. */
const quoted = (s: string): string =>
  `"${s
    .replaceAll(/["\\{}()]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()}"`;
/** In the mail, or in the name of a file of it. */
const orNamed = (word: string): string => `{${quoted(word)} filename:${quoted(word)}}`;
/** `wordOf`: how one word of the text is asked for. */
export function queryOf(q: MailQuery, wordOf = quoted): string {
  const day = (s: string): string => s.replaceAll('-', '/');
  return [
    ...(q.text === undefined ? [] : wordsOf(q.text).map((w) => wordOf(w))),
    ...(q.from === undefined ? [] : [`from:${quoted(q.from)}`]),
    ...(q.to === undefined ? [] : [`to:${quoted(q.to)}`]),
    ...(q.subject === undefined ? [] : [`subject:${quoted(q.subject)}`]),
    ...(q.after === undefined ? [] : [`after:${day(q.after)}`]),
    ...(q.before === undefined ? [] : [`before:${day(q.before)}`]),
    ...(q.hasAttachment === undefined ? [] : [`${q.hasAttachment ? '' : '-'}has:attachment`]),
    ...(q.label === undefined ? [] : [`label:${quoted(q.label)}`]),
    '-in:drafts',
  ].join(' ');
}
/** The words that must all be there; what the asker has put in quotes stays together. */
export const wordsOf = (text: string): string[] =>
  [...text.matchAll(/"([^"]+)"|([^\s"]+)/g)]
    .map((m) => m[1] ?? m[2] ?? '')
    .filter((w) => /[\p{L}\p{N}]/u.test(w));

const OWN_LABEL = /^Label_/;
const labelsIn = (m: JsonObject): string[] => {
  const all = m['labelIds'];
  return Array.isArray(all) ? all.filter((l) => typeof l === 'string') : [];
};
const linesIn = (payload: JsonObject | undefined): HeaderLine[] =>
  listIn(payload, 'headers').map((h) => ({ name: textIn(h, 'name'), value: textIn(h, 'value') }));

function headOf(m: JsonObject): Head {
  const payload = objectIn(m, 'payload');
  const lines = linesIn(payload);
  const labels = labelsIn(m);
  const people = (name: string) => valuesOf(lines, name).flatMap(peopleIn);
  const [from = null] = people('from');
  const type = valuesOf(lines, 'content-type')[0] ?? textIn(payload, 'mimeType');
  const parts = partsOf(payload);
  return {
    ...{ id: textIn(m, 'id'), threadId: textIn(m, 'threadId'), date: Number(textIn(m, 'internalDate')) || 0 },
    ...{ from, fromText: lineOf(decodedWords(valuesOf(lines, 'from')[0] ?? ''), 300) },
    ...{ to: people('to'), cc: people('cc'), replyTo: people('reply-to') },
    ...{ subject: subjectOf(valuesOf(lines, 'subject')[0] ?? ''), snippet: snippetOf(textIn(m, 'snippet')) },
    // Without its parts, what it is made of says so.
    hasAttachment: parts.length > 1 ? parts.some((p) => p.name !== '') : /^\s*multipart\/mixed/i.test(type),
    ...{ sent: labels.includes('SENT'), draft: labels.includes('DRAFT') },
    ...{ away: labels.includes('TRASH') || labels.includes('SPAM'), spam: labels.includes('SPAM'), labels },
    ...{ automatic: isAutomatic(lines, from), authenticated: provedBy(lines, from, saidByGoogle) },
  };
}
/** Gmail writes `&#39;` and four others of its kind into this one text. */
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const snippetOf = (s: string): string =>
  lineOf(
    s.replaceAll(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ENTITIES[e] ?? ''),
    SNIPPET,
  );

interface Part {
  type: string;
  name: string;
  charset: string | undefined;
  /** The provider's id of what is not in the answer. */
  id: string;
  partId: string;
  data: string;
  size: number;
  isAttached: boolean;
  disposition: string;
  contentId: string;
}
const isText = (p: Part): boolean => p.name === '' && !p.isAttached && /^text\/(?:plain|html)$/.test(p.type);
const MOST_PARTS = 500;
/** All parts that hold something, from the first to the last, however they are nested. */
function partsOf(payload: JsonObject | undefined): Part[] {
  const out: Part[] = [];
  const open = payload === undefined ? [] : [payload];
  while (open.length > 0 && out.length < MOST_PARTS) {
    const p = open.shift();
    if (p === undefined) break;
    const type = textIn(p, 'mimeType').toLowerCase();
    const inner = listIn(p, 'parts');
    const lines = linesIn(p);
    const name = fileNameOf(filenameIn(lines, textIn(p, 'filename')));
    // A mail that is attached has parts of its own, and is one file here.
    if (inner.length > 0 && !(type === 'message/rfc822' && p !== payload)) {
      open.unshift(...inner);
      continue;
    }
    const body = objectIn(p, 'body');
    const said = valuesOf(lines, 'content-type')[0] ?? '';
    const how = valuesOf(lines, 'content-disposition')[0] ?? '';
    const disposition = /^\s*(attachment|inline)/i.exec(how)?.[1]?.toLowerCase() ?? '';
    out.push({
      ...{ type, name, charset: /charset\s*=\s*"?([\w:.-]+)/i.exec(said)?.[1] },
      ...{ id: textIn(body, 'attachmentId'), partId: textIn(p, 'partId'), data: textIn(body, 'data') },
      size: Number(body?.['size'] ?? 0),
      isAttached: disposition === 'attachment',
      ...{ disposition, contentId: valuesOf(lines, 'content-id')[0] ?? '' },
    });
  }
  return out;
}
/**
 * Google gives the name as it was meant. One that it hands on just as it stands in the line, and that the line has in no other
 * form, was not read by it, and is read here.
 */
function filenameIn(lines: readonly HeaderLine[], given: string): string {
  const said = ['content-disposition', 'content-type'].flatMap((name) => valuesOf(lines, name)).join(';');
  const isRaw = said.includes(given) && !/\bname\*/i.test(said.replaceAll(/\bfilename\*/gi, 'name*'));
  return isRaw ? decodedWords(given) : given;
}
const listed = (p: Part, html: string | null = null): MailAttachment[] =>
  p.type.startsWith('multipart/') || (p.size === 0 && p.name === '' && p.id === '')
    ? []
    : [
        {
          ...{ id: p.partId, name: p.name === '' ? nameless(p.type) : p.name, mediaType: p.type },
          ...{ size: p.size, ...(isInlinePicture(p, html) ? { isInline: true } : {}) },
        },
      ];
/** What a part without a name is called. */
export const nameless = (type: string): string =>
  type === 'message/rfc822' ? 'attached mail' : type.startsWith('image/') ? 'picture' : 'file without a name';
const from64 = (data: string): Uint8Array => Buffer.from(data, 'base64url');
