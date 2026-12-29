import type { JsonObject } from '@xinu/proto';
import type { Answer } from '../fixture-web.ts';
import {
  type Mail,
  type MailBox,
  type Query,
  hasFile,
  isNamed,
  json,
  ownId,
  personIn,
  previewOf,
  wordsOf,
} from './box.ts';

// Mail in Microsoft Graph 1.0 as its public reference describes it (24 December 2026).

const AT = 'https://graph.microsoft.com';
export const no = (status: number, code: string): Answer =>
  json({ error: { code, message: 'words for a person', innerError: { date: 'now' } } }, status);
const notFound = (): Answer => no(404, 'ErrorItemNotFound');

const FOLDERS = {
  ...{ inbox: 'inbox', archive: 'archive', sentitems: 'sent', drafts: 'drafts' },
  ...{ deleteditems: 'bin', junkemail: 'spam' },
} as const;
const folderId = (f: Mail['folder']): string => `AAfolder-${f}=`;
const timeText = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');
const personOf = (line: string): JsonObject => ({ emailAddress: { ...personIn(line) } });

/** One question in the search language of Microsoft, as far as anybody here asks one. Null when it cannot be read. */
export function finds(words: string, m: Mail): boolean | null {
  let all = true;
  for (const part of words.split(' AND ')) {
    const is = one(part, m);
    if (is === null) return null;
    all &&= is;
  }
  return all;
}
function one(part: string, m: Mail): boolean | null {
  const either = /^\((.*) OR (.*)\)$/.exec(part);
  if (either !== null) {
    const [a, b] = [one(either[1] ?? '', m), one(either[2] ?? '', m)];
    return a === null || b === null ? null : a || b;
  }
  const day = /^received(>=|<)(\d{4}-\d{2}-\d{2})$/.exec(part);
  if (day !== null)
    return day[1] === '<' ? m.at < Date.parse(day[2] ?? '') : m.at >= Date.parse(day[2] ?? '');
  const has = /^hasAttachments:(true|false)$/.exec(part);
  if (has !== null) return hasFile(m) === (has[1] === 'true');
  const said = /^(?:([a-z]+):)?"([^"]*)"$/.exec(part);
  if (said === null) return null;
  const v = (said[2] ?? '').toLowerCase();
  const inAny = (list: readonly string[]): boolean => list.some((x) => x.toLowerCase().includes(v));
  switch (said[1]) {
    case undefined:
      return wordsOf(m).includes(v);
    case 'from':
      return inAny([m.from]);
    case 'to':
      return inAny(m.to);
    case 'cc':
      return inAny(m.cc);
    case 'subject':
      return inAny([m.subject]);
    case 'attachment':
      return isNamed(m, v);
    case 'category':
      return m.labels.some((l) => l.toLowerCase() === v);
    default:
      return null;
  }
}

export class FakeGraph {
  readonly #pages = new Map<string, () => Answer>();
  /** What a position stands for: the number of the last change that it knows. */
  readonly #positions = new Map<string, number>();

  /** `immutable`: the program asked for ids that stay when a mail is moved. */
  answer(box: MailBox, path: string, q: Query, immutable: boolean): Answer {
    const next = q.get('$skiptoken') ?? '';
    if (next !== '') return this.#pages.get(next)?.() ?? no(400, 'ErrorInvalidUrlQuery');
    const idOf = (m: Mail): string => (immutable ? m.id : `${m.id}-in-${m.folder}`);
    if (path === '')
      return json({
        displayName: box.name,
        ...{
          mail: box.address ?? box.person.email,
          userPrincipalName: `upn-${box.person.email}`,
          otherMails: [],
        },
        proxyAddresses: [
          `SMTP:${box.address ?? box.person.email}`,
          ...box.aliases.map((a) => `smtp:${a}`),
          'EUM:100;x=y',
        ],
      });
    if (path === '/messages')
      return this.#list(
        box,
        box.list(() => true),
        path,
        q,
        idOf,
      );
    const inFolder = /^\/mailFolders\/([a-z]+)(\/messages(?:\/delta)?)?$/.exec(path);
    if (inFolder !== null) {
      const folder = (FOLDERS as Record<string, Mail['folder'] | undefined>)[inFolder[1] ?? ''];
      if (folder === undefined) return no(404, 'ErrorFolderNotFound');
      if (inFolder[2] === undefined) return json({ id: folderId(folder) });
      if (inFolder[2].endsWith('delta')) return this.#delta(box, folder, path, q, idOf);
      return this.#list(
        box,
        box.list((m) => m.folder === folder),
        path,
        q,
        idOf,
      );
    }
    const [, id = '', rest = ''] = /^\/messages\/([^/]+)(\/.*)?$/.exec(path) ?? [];
    const m = box.mails.find((x) => idOf(x) === decodeURIComponent(id));
    if (m === undefined) return notFound();
    if (rest === '') return json(this.#mail(m, q, idOf));
    if (rest === '/attachments')
      return json({
        value: m.files.map((f, i) => ({
          '@odata.type': `#microsoft.graph.${f.link === true ? 'reference' : 'file'}Attachment`,
          ...{ id: `${m.id}-file-${i + 1}=`, name: f.name, contentType: f.link === true ? null : f.type },
          ...{ size: f.data.length, isInline: f.inline === true },
        })),
      });
    const n = /^\/attachments\/.*-file-(\d+)(?:=|%3D)\/\$value$/.exec(rest)?.[1];
    const f = m.files[Number(n ?? 0) - 1];
    if (f === undefined) return notFound();
    return f.link === true ? no(405, 'ErrorInvalidRequest') : { type: f.type, body: f.data };
  }

  /** What changes a mail: its categories, for whoever knows its newest state, and the folder that it lies in. */
  change(box: MailBox, path: string, body: JsonObject, o: { immutable: boolean; tag?: string }): Answer {
    const [, id = '', isMove] = /^\/messages\/([^/]+)(\/move)?$/.exec(path) ?? [];
    const idOf = (m: Mail): string => (o.immutable ? m.id : `${m.id}-in-${m.folder}`);
    const m = box.mails.find((x) => idOf(x) === decodeURIComponent(id));
    if (m === undefined) return notFound();
    if (isMove !== undefined) {
      const to = (FOLDERS as Record<string, Mail['folder'] | undefined>)[body['destinationId'] as string];
      if (to === undefined) return no(404, 'ErrorFolderNotFound');
      box.move(m, to);
    } else {
      if (o.tag !== undefined && o.tag !== tagOf(m)) return no(412, 'ErrorIrresolvableConflict');
      m.labels = body['categories'] as string[];
    }
    return json({ id: idOf(m), parentFolderId: folderId(m.folder), categories: m.labels });
  }

  #list(box: MailBox, from: Mail[], path: string, q: Query, idOf: (m: Mail) => string): Answer {
    const [search, filter, order] = [q.get('$search'), q.get('$filter'), q.get('$orderby')];
    const top = Number(q.get('$top') ?? 10);
    if (!(top >= 1 && top <= 1000)) return no(400, 'ErrorInvalidUrlQuery');
    let all = from;
    if (search !== null) {
      if (order !== null || filter !== null) return no(400, 'SearchWithOrderBy');
      const words = /^"(.*)"$/s.exec(search)?.[1]?.replaceAll('\\"', '"');
      const found = all.map((m) => (words === undefined ? null : finds(words, m)));
      if (found.includes(null)) return no(400, 'BadRequest');
      all = all.filter((_, i) => found[i] === true);
    }
    if (filter !== null) {
      const by = / and from\/emailAddress\/address eq '((?:[^']|'')*)'$/.exec(filter);
      if (by !== null) {
        const address = by[1]?.replaceAll("''", "'").toLowerCase();
        all = all.filter((m) => personIn(m.from).address.toLowerCase() === address);
      }
      const is = /^(conversationId|sentDateTime|receivedDateTime) (eq|ge) '?([^']*)'?$/.exec(
        filter.slice(0, by?.index),
      );
      if (is === null) return no(400, 'ErrorInvalidUrlQueryFilter');
      if (is[1] === 'conversationId' && order !== null) return no(400, 'InefficientFilter');
      all = all.filter((m) =>
        is[1] === 'conversationId' ? m.thread === is[3] : m.at >= Date.parse(is[3] ?? ''),
      );
    }
    const size = Math.min(top, box.page);
    const count = q.get('$count') === 'true' ? { '@odata.count': all.length } : {};
    const page = (at: number, n: number): Answer =>
      json({
        ...count,
        value: all.slice(at, at + n).map((m) => this.#mail(m, q, idOf)),
        ...(at + n < all.length ? { '@odata.nextLink': this.#next(path, () => page(at + n, size)) } : {}),
      });
    return page(0, box.emptyFirst && all.length > 0 ? 0 : size);
  }
  #next(path: string, answer: () => Answer): string {
    const token = `page-${this.#pages.size + 1}`;
    this.#pages.set(token, answer);
    return `${AT}/v1.0/me${path}?$skiptoken=${token}`;
  }

  #delta(box: MailBox, folder: Mail['folder'], path: string, q: Query, idOf: (m: Mail) => string): Answer {
    const token = q.get('$deltatoken');
    const known = token === null ? null : this.#positions.get(token);
    if (known === undefined || (known !== null && known < box.knownFrom)) return no(410, 'syncStateNotFound');
    const after = Date.parse(/^receivedDateTime ge (.*)$/.exec(q.get('$filter') ?? '')?.[1] ?? '');
    const isIn = (id: string): Mail[] => box.mails.filter((m) => m.id === id && m.folder === folder);
    const rows: JsonObject[] =
      known === null
        ? box.list((m) => m.folder === folder && !(m.at < after)).map((m) => ({ id: idOf(m) }))
        : [
            ...box.came.filter((x) => x.n > known).flatMap((x) => isIn(x.id).map((m) => ({ id: idOf(m) }))),
            ...box.gone
              .filter((x) => x.n > known)
              .map((x) => ({ id: x.id, '@removed': { reason: 'deleted' } })),
          ];
    const now = box.now;
    const page = (at: number): Answer => {
      const end = at + box.page;
      if (end < rows.length)
        return json({ value: rows.slice(at, end), '@odata.nextLink': this.#next(path, () => page(end)) });
      const position = `at-${this.#positions.size + 1}`;
      this.#positions.set(position, now);
      return json({
        value: rows.slice(at, end),
        '@odata.deltaLink': `${AT}/v1.0/me${path}?$deltatoken=${position}`,
      });
    };
    return page(0);
  }

  #mail(m: Mail, q: Query, idOf: (m: Mail) => string): JsonObject {
    const time = timeText(m.at);
    const all: JsonObject = {
      ...{ id: idOf(m), conversationId: m.thread, receivedDateTime: time, sentDateTime: time },
      ...{ from: personOf(m.from), toRecipients: m.to.map(personOf), ccRecipients: m.cc.map(personOf) },
      replyTo: m.replyTo === undefined ? [] : [personOf(m.replyTo)],
      ...{ subject: m.subject, bodyPreview: previewOf(m), hasAttachments: hasFile(m) },
      ...{ parentFolderId: folderId(m.folder), isDraft: m.folder === 'drafts', categories: m.labels },
      body: { contentType: 'html', content: pageOf(m) },
      internetMessageId: m.headers.find(([n]) => n.toLowerCase() === 'message-id')?.[1] ?? ownId(m),
      webLink: `https://outlook.example/owa/?ItemID=${encodeURIComponent(idOf(m))}&exvsurl=1`,
      internetMessageHeaders: m.headers.map(([name, value]) => ({ name, value })),
    };
    const wanted = q.get('$select')?.split(',');
    // The lines above a mail are given only to whoever names them.
    const names = wanted ?? Object.keys(all).filter((k) => !k.startsWith('internetMessage'));
    for (const k of names) if (!(k in all)) throw new Error(`Graph has no ${k} of a mail`);
    return { '@odata.etag': tagOf(m), ...Object.fromEntries(names.map((k) => [k, all[k] ?? null])) };
  }
}
/** Another one after each change of the mail. */
const tagOf = (m: Mail): string =>
  `W/"${Buffer.from(`${m.folder} ${m.labels.join(' ')}`).toString('base64')}"`;
/** It makes a page of every text, and reads every encoding itself. */
function pageOf(m: Mail): string {
  if (m.html !== undefined) return m.html;
  const text = m.bytes === undefined ? (m.text ?? '') : new TextDecoder(m.bytes.charset).decode(m.bytes.data);
  if (m.bytes?.type === 'text/html') return text;
  const safe = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<html><head><meta name="Generator" content="Microsoft Exchange Server"></head><body><font size="2"><span style="font-size:11pt;"><div class="PlainText">${safe.replaceAll('\n', '<br>\n')}</div></span></font></body></html>`;
}
