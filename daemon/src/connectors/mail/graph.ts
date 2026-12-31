import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { parseHandle } from '../shared/handles.ts';
import {
  type MailClient,
  type Provider,
  ProviderRefused,
  type Refusal,
  eachOf,
  idIn,
  isObject,
  listIn,
  namesIn,
  objectIn,
  textIn,
} from './client.ts';
import { nameless, wordsOf } from './gmail.ts';
import {
  type HeaderLine,
  fileNameOf,
  givenName,
  givenSubject,
  isAutomatic,
  isMarked,
  lineOf,
  linkedBy,
  provedBy,
  saidByMicrosoft,
} from './headers.ts';
import { listOf } from './leave.ts';
import { threadPage } from './thread-page.ts';
import type {
  Changes,
  Filed,
  Head,
  Linked,
  MailAttachment,
  MailBackend,
  MailQuery,
  Named,
  Profile,
  Standing,
  Whole,
} from './types.ts';

// Microsoft Graph as Microsoft publishes it, for work accounts and personal ones alike.

const ME = '/v1.0/me';
const PAGE = 100;
/** One less than Microsoft allows at one mailbox, so that a question of somebody else still finds a place. */
const AT_ONCE = 3;
const MOST_PAGES = 100;
const MOST_CHANGES = 2000;
/** Looked through for one that was sent by a send of ours. */
const MOST_SENT = 500;
const SNIPPET = 300;
const HEAD = [
  ...([
    'id',
    'conversationId',
    'receivedDateTime',
    'sentDateTime',
    'from',
    'toRecipients',
    'ccRecipients',
  ] as const),
  ...([
    'replyTo',
    'subject',
    'bodyPreview',
    'hasAttachments',
    'parentFolderId',
    'isDraft',
    'categories',
  ] as const),
];
const HEADS = HEAD.join(',');
/** With the lines that the receiving server wrote, by which a sender is proved. */
const WHOLE = [...HEAD, 'internetMessageId', 'body', 'internetMessageHeaders', 'webLink'].join(',');
/** Folders that Microsoft has in every mailbox, whatever they are called there. */
const FOLDERS = ['sentitems', 'deleteditems', 'junkemail', 'drafts'] as const;
type Folders = Readonly<Record<(typeof FOLDERS)[number], string>>;
const NO_FOLDERS: Folders = { sentitems: '', deleteditems: '', junkemail: '', drafts: '' };

export const GRAPH: Provider = {
  origin: 'https://graph.microsoft.com',
  // Without the first, a mail gets another id each time that it is moved to another folder.
  headers: { prefer: 'IdType="ImmutableId", outlook.body-content-type="html"' },
  codesIn(body) {
    const error = objectIn(isObject(body) ? body : undefined, 'error');
    const inner = objectIn(error, 'innerError') ?? objectIn(error, 'innererror');
    return [textIn(error, 'code'), textIn(inner, 'code')].filter(Boolean).map((c) => c.toLowerCase());
  },
  meaning({ status, codes }: Refusal) {
    const has = (code: RegExp): boolean => codes.some((c) => code.test(c));
    // A work or personal account without a mailbox at Microsoft.
    if (has(/mailboxnotenabledforrestapi|mailboxnothostedinexchangeonline/))
      return { reason: 'not_supported' };
    if (status === 403 && has(/accesspolicy|conditionalaccess/)) return { reason: 'admin_must_approve' };
    if (has(/invalididmalformed|iteminvalid|itemnotfound|folderdoesnotexist/)) return { code: 'not_found' };
    if (has(/mailboxconcurrency|applicationthrottled|toomanyrequests/)) return { again: true };
    return null;
  },
};

export class Graph implements MailBackend {
  readonly id = 'graph';
  readonly #client: Pick<MailClient, 'json' | 'bytes'>;
  readonly #clock: Pick<Clock, 'now'>;

  constructor(client: Pick<MailClient, 'json' | 'bytes'>, clock: Pick<Clock, 'now'>) {
    [this.#client, this.#clock] = [client, clock];
  }

  async profile(c: Credentials): Promise<Profile> {
    const me = await this.#client.json(c, ME, {
      $select: 'mail,userPrincipalName,proxyAddresses,otherMails,displayName',
    });
    const all = me['proxyAddresses'];
    // `SMTP:` in capitals is the main one; the others of its kind are aliases. There are also those of a telephone.
    const aliases = (Array.isArray(all) ? all : []).flatMap((a) =>
      typeof a === 'string' && /^smtp:/i.test(a) ? [a.slice('smtp:'.length)] : [],
    );
    const address = textIn(me, 'mail') || textIn(me, 'userPrincipalName');
    const name = textIn(me, 'displayName');
    return {
      ...{ address, own: [...new Set([address, ...aliases])].filter(Boolean) },
      ...(name === '' ? {} : { name }),
    };
  }

  /** The ids of the folders are asked for with each piece of work: nothing of an account is kept between two. */
  readonly #known = new WeakMap<Credentials, Folders>();
  async #folders(c: Credentials): Promise<Folders> {
    const known = this.#known.get(c);
    if (known !== undefined) return known;
    const ids = await Promise.all(FOLDERS.map((f) => this.#folder(c, f)));
    const folders = Object.fromEntries(FOLDERS.map((f, i) => [f, ids[i] ?? ''])) as unknown as Folders;
    this.#known.set(c, folders);
    return folders;
  }
  /** Empty when this mailbox has none of this name. */
  async #folder(c: Credentials, name: string): Promise<string> {
    try {
      return textIn(await this.#client.json(c, `${ME}/mailFolders/${name}`, { $select: 'id' }), 'id');
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return '';
      throw e;
    }
  }

  search(c: Credentials, q: MailQuery, limit: number): Promise<Head[]> {
    return this.#found(c, queryOf(q), limit);
  }
  async *fromHeads(c: Credentials, from: string, since: number): AsyncIterable<Head> {
    const folders = await this.#folders(c);
    const query = {
      $filter: `receivedDateTime ge ${timeOf(since)} and from/emailAddress/address eq '${from.replaceAll("'", "''")}'`,
      $orderby: 'receivedDateTime desc',
      $select: HEADS,
      $top: PAGE,
    };
    for await (const m of this.#all(c, `${ME}/messages`, query)) yield headOf(m, folders);
  }
  async #found(c: Credentials, words: string, limit: number): Promise<Head[]> {
    const found: Head[] = [];
    for await (const h of this.#matching(c, words, limit)) {
      found.push(h);
      if (found.length >= limit) break;
    }
    return found.sort((a, b) => b.date - a.date);
  }
  async *#matching(c: Credentials, words: string, limit: number): AsyncGenerator<Head> {
    const folders = await this.#folders(c);
    // A search has an order of its own, and Microsoft takes no other beside it.
    const query =
      words === ''
        ? { $orderby: 'receivedDateTime desc' }
        : { $search: `"${words.replaceAll('\\', ' ').replaceAll('"', '\\"')}"` };
    for await (const m of this.#all(c, `${ME}/messages`, { ...query, $select: HEADS, $top: pageOf(limit) })) {
      const h = headOf(m, folders);
      if (!h.draft && !h.away) yield h;
    }
  }
  /** Every row, over all pages. A page may be empty and still have one behind it. */
  async *#all(
    c: Credentials,
    path: string,
    query: Record<string, string | number>,
  ): AsyncGenerator<JsonObject> {
    let next: string | null = null;
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const page: JsonObject =
        next === null ? await this.#client.json(c, path, query) : await this.#client.json(c, next);
      yield* listIn(page, 'value');
      next = textIn(page, '@odata.nextLink') || null;
      if (next === null) return;
    }
    throw new XinuError('provider_error', 'Microsoft returned only part of the mail list.');
  }

  async files(c: Credentials, q: MailQuery, limit: number): Promise<Filed[]> {
    const heads = await this.#found(c, queryOf({ ...q, hasAttachment: true }, orNamed), limit);
    const all = await eachOf(heads, AT_ONCE, async (h): Promise<Filed | null> => {
      try {
        return { ...h, attachments: await this.#attachments(c, h.id) };
      } catch (e) {
        // Somebody has deleted it since it was found.
        if (e instanceof XinuError && e.code === 'not_found') return null;
        throw e;
      }
    });
    return all.filter((m) => m !== null);
  }
  async filed(c: Credentials, id: string): Promise<Filed> {
    const m = await this.#client.json(c, `${ME}/messages/${idIn(id)}`, { $select: HEADS });
    const head = headOf(m, await this.#folders(c));
    return { ...head, attachments: await this.#attachments(c, head.id) };
  }
  async message(c: Credentials, id: string): Promise<Whole> {
    // The mail alone, and then its folders: more than four questions at once are refused for one mailbox.
    const m = await this.#client.json(c, `${ME}/messages/${idIn(id)}`, { $select: WHOLE });
    const folders = await this.#folders(c);
    return this.#whole(c, m, folders);
  }
  async standing(c: Credentials, id: string): Promise<Standing> {
    const m = await this.#client.json(c, `${ME}/messages/${idIn(id)}`, { $select: HEADS });
    const [inbox, archive, bin] = await Promise.all([
      this.#folder(c, 'inbox'),
      this.#folder(c, 'archive'),
      this.#folder(c, 'deleteditems'),
    ]);
    const places = { inbox, archive, bin };
    const { from, subject, threadId, draft } = headOf(m, NO_FOLDERS);
    const folder = textIn(m, 'parentFolderId');
    const tag = textIn(m, '@odata.etag');
    return {
      ...{ from, subject, threadId, draft },
      labels: namesIn(m, 'categories'),
      folders: places,
      // Without a name a folder is none of the three, and a mailbox may lack one of them.
      place:
        (['inbox', 'archive', 'bin'] as const).find((p) => folder !== '' && places[p] === folder) ??
        'elsewhere',
      ...(tag === '' ? {} : { tag }),
    };
  }
  async thread(c: Credentials, id: string, limit: number, before?: string): Promise<Whole[]> {
    // It goes into a filter, so nothing but an id gets that far.
    if (!CONVERSATION.test(id)) throw new XinuError('not_found', 'there is no such mail in this account');
    const folders = await this.#folders(c);
    // Sorted here: Microsoft refuses a filter by conversation together with an order.
    const query = { $filter: `conversationId eq '${id}'`, $select: HEADS, $top: PAGE };
    const all: Head[] = [];
    for await (const m of this.#all(c, `${ME}/messages`, query)) all.push(headOf(m, folders));
    // What is read is of this thread, whatever the filter let through.
    const own = all.filter((h) => h.threadId === id);
    if (own.length === 0) throw new XinuError('not_found', 'there is no such mail in this account');
    const newest = own.filter((h) => !h.draft && !h.away).sort((a, b) => a.date - b.date);
    const out: Whole[] = [];
    // One after the other, for the same reason.
    for (const h of threadPage(newest, limit, before)) {
      try {
        const m = await this.#client.json(c, `${ME}/messages/${idIn(h.id)}`, { $select: WHOLE });
        out.push(await this.#whole(c, m, folders));
      } catch (e) {
        if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
      }
    }
    return out;
  }
  async #whole(c: Credentials, m: JsonObject, folders: Folders): Promise<Whole> {
    const head = headOf(m, folders);
    const body = objectIn(m, 'body');
    const content = textIn(body, 'content');
    const isPage = /^html$/i.test(textIn(body, 'contentType'));
    // Pictures in the text do not count as attachments there, and are listed all the same.
    const has = head.hasAttachment || /\bcid:/i.test(content);
    const link = textIn(m, 'webLink');
    const list = listOf(linesIn(m), head, saidByMicrosoft);
    const internetId = head.sent ? (linkedBy(sentLinesIn(m)).id ?? linkedBy(linesIn(m)).id) : null;
    return {
      ...(internetId ? { internetId } : {}),
      ...{ ...head, ...(link === '' ? {} : { link }) },
      body: { html: isPage ? content : null, text: isPage ? null : content, cut: false },
      attachments: has ? await this.#attachments(c, head.id) : [],
      ...(list === null ? {} : { list }),
    };
  }
  async #attachments(c: Credentials, id: string): Promise<MailAttachment[]> {
    const query = { $select: 'id,name,contentType,size,isInline', $top: PAGE };
    const out: MailAttachment[] = [];
    for await (const a of this.#all(c, `${ME}/messages/${idIn(id)}/attachments`, query)) {
      const type = textIn(a, 'contentType').toLowerCase();
      const kind = textIn(a, '@odata.type');
      const mediaType =
        type || (/itemAttachment/i.test(kind) ? 'message/rfc822' : 'application/octet-stream');
      const name = fileNameOf(textIn(a, 'name'));
      out.push({
        ...{ id: textIn(a, 'id'), name: name === '' ? nameless(mediaType) : name, mediaType },
        size: Number(a['size'] ?? 0),
        // It says `inline` of any file that a program has put there so. Only a picture stands in a text.
        ...(a['isInline'] === true && mediaType.startsWith('image/') ? { isInline: true as const } : {}),
      });
    }
    return out;
  }
  async attachment(c: Credentials, messageId: string, id: string, maxBytes: number): Promise<Uint8Array> {
    const path = `${ME}/messages/${idIn(messageId)}/attachments/${idIn(id)}/$value`;
    try {
      return await this.#client.bytes(c, path, maxBytes);
    } catch (e) {
      // A link to a file in OneDrive is no file of this mail.
      if (e instanceof ProviderRefused && (e.status === 405 || e.status === 400))
        throw new XinuError('unsupported', 'this is a link to a file and not a file of this mail');
      throw e;
    }
  }

  async *sentHeads(c: Credentials, since: number, limit: number): AsyncGenerator<Head> {
    const folders = await this.#folders(c);
    const query = {
      ...{ $filter: `sentDateTime ge ${timeOf(since)}`, $orderby: 'sentDateTime desc' },
      ...{ $select: HEADS, $top: pageOf(limit) },
    };
    let left = limit;
    for await (const m of this.#all(c, `${ME}/mailFolders/sentitems/messages`, query)) {
      if (left-- <= 0) return;
      yield headOf(m, folders);
    }
  }
  async sentTo(c: Credentials, address: string, since: number, limit: number): Promise<Head[]> {
    const folders = await this.#folders(c);
    const words = queryOf({ to: address, after: dayOf(since) }).replaceAll('"', '\\"');
    const query = { $search: `"${words}"`, $select: HEADS, $top: pageOf(limit) };
    const out: Head[] = [];
    for await (const m of this.#all(c, `${ME}/mailFolders/sentitems/messages`, query)) {
      out.push(headOf(m, folders));
      if (out.length >= limit) break;
    }
    return out.sort((a, b) => b.date - a.date);
  }
  async sentCount(c: Credentials, since: number, most: number): Promise<number> {
    const query = { $filter: `sentDateTime ge ${timeOf(since)}`, $count: 'true', $select: 'id', $top: 1 };
    const got = await this.#client.json(c, `${ME}/mailFolders/sentitems/messages`, query);
    return Math.min(most, Number(got['@odata.count'] ?? 0) || 0);
  }
  async linked(c: Credentials, id: string): Promise<Linked> {
    const query = { $select: 'internetMessageId,internetMessageHeaders' };
    const m = await this.#client.json(c, `${ME}/messages/${idIn(id)}`, query);
    return linkedBy(sentLinesIn(m));
  }
  async sentBy(c: Credentials, mark: string, since: number): Promise<Pick<Head, 'id' | 'threadId'> | null> {
    const query = {
      ...{ $filter: `sentDateTime ge ${timeOf(since)}`, $orderby: 'sentDateTime desc', $top: PAGE },
      $select: 'id,conversationId,internetMessageId,internetMessageHeaders',
    };
    let left = MOST_SENT;
    for await (const m of this.#all(c, `${ME}/mailFolders/sentitems/messages`, query)) {
      if (left-- <= 0) return null;
      if (isMarked(sentLinesIn(m), mark))
        return { id: textIn(m, 'id'), threadId: textIn(m, 'conversationId') };
    }
    return null;
  }
  async newestFrom(c: Credentials, address: string, since: number): Promise<Head | null> {
    const found = await this.search(c, { from: address, after: dayOf(since) }, 5);
    return found.find((h) => !h.sent && h.from?.handle.value === address) ?? null;
  }
  async newestInInbox(c: Credentials): Promise<Head | null> {
    const query = { $orderby: 'receivedDateTime desc', $select: HEADS, $top: 1 };
    const [m] = listIn(await this.#client.json(c, `${ME}/mailFolders/inbox/messages`, query), 'value');
    return m === undefined ? null : headOf(m, NO_FOLDERS);
  }
  /** Microsoft keeps it in Outlook and gives it to no program. */
  signature(): Promise<null> {
    return Promise.resolve(null);
  }

  /** The pages of a first look are walked to their end, for only the last one has the position. */
  async position(c: Credentials): Promise<string> {
    const query = {
      ...{
        changeType: 'created',
        $select: 'id',
        $filter: `receivedDateTime ge ${timeOf(this.#clock.now())}`,
      },
    };
    const got = await this.#walk(c, DELTA, query);
    if (got === null) throw new XinuError('provider_error', 'the mail service gave no position');
    return got.position;
  }
  async changes(c: Credentials, position: string): Promise<Changes> {
    if (!position.startsWith(`${GRAPH.origin}${DELTA}`)) return { lost: true };
    try {
      const got = await this.#walk(c, position, {});
      return got === null ? { lost: true } : { lost: false, ...got };
    } catch (e) {
      const isGone =
        e instanceof ProviderRefused &&
        (e.status === 410 || e.codes.some((x) => /syncstate(?:notfound|invalid)|resyncrequired/.test(x)));
      if (isGone) return { lost: true };
      throw e;
    }
  }
  /** Null: there is more of it than anybody works through one by one. */
  async #walk(
    c: Credentials,
    from: string,
    query: Record<string, string>,
  ): Promise<{ ids: string[]; position: string } | null> {
    const ids = new Set<string>();
    let page = await this.#client.json(c, from, query);
    for (let n = 0; n < MOST_PAGES; n += 1) {
      // What was taken out of the inbox stands there with `@removed`.
      for (const m of listIn(page, 'value')) if (m['@removed'] === undefined) ids.add(textIn(m, 'id'));
      const position = textIn(page, '@odata.deltaLink');
      if (position !== '') return { ids: [...ids], position };
      const next = textIn(page, '@odata.nextLink');
      if (next === '' || ids.size > MOST_CHANGES) return null;
      page = await this.#client.json(c, next);
    }
    return null;
  }
  async inboxSince(c: Credentials, since: number, limit: number): Promise<{ ids: string[]; all: boolean }> {
    const query = {
      ...{ $filter: `receivedDateTime ge ${timeOf(since)}`, $orderby: 'receivedDateTime desc' },
      ...{ $select: 'id', $top: PAGE },
    };
    const ids: string[] = [];
    for await (const m of this.#all(c, `${ME}/mailFolders/inbox/messages`, query)) {
      if (ids.length === limit) return { ids, all: false };
      ids.push(textIn(m, 'id'));
    }
    return { ids, all: true };
  }
}
const DELTA = `${ME}/mailFolders/inbox/messages/delta`;
const pageOf = (limit: number): number => Math.max(1, Math.min(limit, PAGE));
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 'YYYY-MM-DD'.length);
const timeOf = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');
/** The id of a conversation is written in the letters of Base64, in one of its two forms. */
const CONVERSATION = /^[\w+/=-]{1,500}$/;

/** The search of Microsoft (KQL). Each value stands in quotes, so that no word in it is a command. */
const value = (s: string): string =>
  `"${s
    .replaceAll(/["\\*():<>=]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()}"`;
/** In the mail, or in the name of a file of it: Microsoft looks at that only when it is asked to. */
const orNamed = (word: string): string => `(${value(word)} OR attachment:${value(word)})`;
/** `wordOf`: how one word of the text is asked for. */
export function queryOf(q: MailQuery, wordOf = value): string {
  return [
    ...(q.text === undefined ? [] : wordsOf(q.text).map((w) => wordOf(w))),
    ...(q.from === undefined ? [] : [`from:${value(q.from)}`]),
    ...(q.to === undefined ? [] : [`(to:${value(q.to)} OR cc:${value(q.to)})`]),
    ...(q.subject === undefined ? [] : [`subject:${value(q.subject)}`]),
    ...(q.after === undefined ? [] : [`received>=${q.after}`]),
    ...(q.before === undefined ? [] : [`received<${q.before}`]),
    ...(q.hasAttachment === undefined ? [] : [`hasAttachments:${String(q.hasAttachment)}`]),
    ...(q.label === undefined ? [] : [`category:${value(q.label)}`]),
  ].join(' AND ');
}

const addressIn = (o: JsonObject | undefined): JsonObject | undefined => objectIn(o, 'emailAddress');
/** An address inside of one organisation can be a path of its directory, which nobody can write to. */
function personIn(o: JsonObject | undefined): Named[] {
  const at = addressIn(o);
  const handle = parseHandle('email', textIn(at, 'address'));
  return handle === null ? [] : [{ handle, name: givenName(textIn(at, 'name')) }];
}
const linesIn = (m: JsonObject): HeaderLine[] =>
  listIn(m, 'internetMessageHeaders').map((h) => ({ name: textIn(h, 'name'), value: textIn(h, 'value') }));

/** What was sent has no lines there but its id, which stands beside them. */
const sentLinesIn = (m: JsonObject): HeaderLine[] => [
  { name: 'Message-ID', value: textIn(m, 'internetMessageId') },
  ...linesIn(m).filter((l) => l.name.toLowerCase() !== 'message-id'),
];

function headOf(m: JsonObject, folders: Folders): Head {
  const lines = linesIn(m);
  const folder = textIn(m, 'parentFolderId');
  const isIn = (f: keyof Folders): boolean => folder !== '' && folders[f] === folder;
  const from = objectIn(m, 'from');
  const [who = null] = personIn(from);
  const sent = isIn('sentitems');
  const categories = m['categories'];
  const people = (k: string): Named[] => listIn(m, k).flatMap(personIn);
  const at = Date.parse(
    textIn(m, sent ? 'sentDateTime' : 'receivedDateTime') || textIn(m, 'receivedDateTime'),
  );
  return {
    ...{ id: textIn(m, 'id'), threadId: textIn(m, 'conversationId'), date: Number.isNaN(at) ? 0 : at },
    ...{
      from: who,
      fromText: lineOf(textIn(addressIn(from), 'name') || textIn(addressIn(from), 'address'), 300),
    },
    ...{ to: people('toRecipients'), cc: people('ccRecipients'), replyTo: people('replyTo') },
    ...{ subject: givenSubject(textIn(m, 'subject')), snippet: lineOf(textIn(m, 'bodyPreview'), SNIPPET) },
    ...{ hasAttachment: m['hasAttachments'] === true, sent },
    ...{ draft: m['isDraft'] === true || isIn('drafts') },
    ...{ away: isIn('deleteditems') || isIn('junkemail'), spam: isIn('junkemail') },
    labels: Array.isArray(categories) ? categories.filter((x) => typeof x === 'string') : [],
    automatic: isAutomatic(lines, who),
    authenticated: provedBy(lines, who, saidByMicrosoft),
  };
}
