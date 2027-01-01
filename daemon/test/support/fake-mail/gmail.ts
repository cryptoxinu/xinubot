import type { Json, JsonObject } from '@xinu/proto';
import type { Answer } from '../fixture-web.ts';
import {
  type Mail,
  type MailBox,
  type Query,
  hasFile,
  hasId,
  isNamed,
  json,
  ownId,
  previewOf,
  wordsOf,
} from './box.ts';

// The Gmail API as its public reference describes it (24 December 2026).

const no = (code: number, status: string, reason: string): Answer =>
  json({ error: { code, message: 'words for a person', status, errors: [{ reason }] } }, code);
export const notFound = (): Answer => no(404, 'NOT_FOUND', 'notFound');
const badRequest = (): Answer => no(400, 'INVALID_ARGUMENT', 'invalidArgument');

const FOLDERS = {
  ...{ inbox: ['INBOX', 'UNREAD'], archive: [], sent: ['SENT'], drafts: ['DRAFT'] },
  ...{ bin: ['TRASH'], spam: ['SPAM'] },
} as const;
const idOf = (box: MailBox, label: string): string => `Label_${box.labels.indexOf(label) + 1}`;
const labelsOf = (box: MailBox, m: Mail): string[] => [
  ...FOLDERS[m.folder],
  ...m.labels.map((l) => idOf(box, l)),
];
const isAway = (m: Mail): boolean => m.folder === 'bin' || m.folder === 'spam';
const b64 = (data: Uint8Array | string): string => Buffer.from(data).toString('base64url');

/** One question in the search language of Gmail, as far as anybody here asks one. */
export const finds = (q: string, m: Mail): boolean => each(q, m).every(Boolean);
/** What each part of a question says of this mail. In `{a b}` one of them is enough. */
function each(q: string, m: Mail): boolean[] {
  const parts = [...q.matchAll(/(-)?(?:\{([^{}]*)\}|(?:([a-z]+):)?(?:"([^"]*)"|([^\s"{}]+)))/g)];
  return parts.map(([, not, either, op, inQuotes, bare]) => {
    if (either !== undefined) return each(either, m).some(Boolean) !== (not === '-');
    const v = (inQuotes ?? bare ?? '').toLowerCase();
    const is = ((): boolean => {
      switch (op) {
        case 'from':
          return m.from.toLowerCase().includes(v);
        case 'to':
          return [...m.to, ...m.cc].some((x) => x.toLowerCase().includes(v));
        case 'subject':
          return m.subject.toLowerCase().includes(v);
        case 'filename':
          return isNamed(m, v);
        case 'after':
          return m.at >= timeOf(v);
        case 'before':
          return m.at < timeOf(v);
        case 'has':
          return v === 'attachment' && hasFile(m);
        case 'label':
          return m.labels.some((l) => l.toLowerCase() === v);
        case 'in':
          return m.folder === v;
        case undefined:
          return wordsOf(m).includes(v);
        default:
          throw new Error(`this search knows no ${op}`);
      }
    })();
    return is !== (not === '-');
  });
}
const timeOf = (v: string): number =>
  /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v.replaceAll('/', '-'));

export class FakeGmail {
  /** A text larger than this is not in the answer, and has an id to be asked for. */
  inlineMost = 100_000;
  /** The ids of files that were given out. Each look gives new ones, and all of them work. */
  readonly #files = new Map<string, Uint8Array>();

  answer(box: MailBox, path: string, q: Query): Answer {
    if (path === '/profile')
      return json({
        ...{ emailAddress: box.address ?? box.person.email, historyId: String(box.now) },
        ...{ messagesTotal: box.mails.length, threadsTotal: box.mails.length },
      });
    if (path === '/settings/sendAs')
      return json({
        sendAs: [box.address ?? box.person.email, ...box.aliases].map((sendAsEmail, i) => ({
          ...{ sendAsEmail, isDefault: i === 0, isPrimary: i === 0 },
          signature: i === 0 ? box.signature : '',
          displayName: i === 0 ? box.name : '',
        })),
      });
    if (path === '/labels')
      return json({
        labels: [
          ...['INBOX', 'SENT', 'TRASH'].map((id) => ({ id, name: id, type: 'system' })),
          ...box.labels.map((name) => ({ id: idOf(box, name), name, type: 'user' })),
        ],
      });
    if (path === '/messages') return this.#list(box, q);
    if (path === '/history') return this.#history(box, q);
    const file = /^\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
    if (file !== null) {
      const data = this.#files.get(`${file[1] ?? ''} ${file[2] ?? ''}`);
      if (data === undefined || box.find(file[1] ?? '') === undefined) return notFound();
      return json({ size: data.length, data: b64(data) });
    }
    const m = box.find(/^\/messages\/([^/]+)$/.exec(path)?.[1] ?? '');
    if (m !== undefined) {
      const mail = this.#mail(box, m, q.get('format') ?? 'full', q.getAll('metadataHeaders'));
      // Of the fields that somebody names, only the one with the bytes makes a difference here.
      const fields = q.get('fields');
      return json(fields === null || /\bdata\b/.test(fields) ? mail : withoutBytes(mail));
    }
    const id = /^\/threads\/([^/]+)$/.exec(path)?.[1];
    const all = box.mails.filter((x) => x.thread === id);
    if (id === undefined || all.length === 0) return notFound();
    const format = q.get('format') ?? 'full';
    return json({ id, historyId: String(box.now), messages: all.map((x) => this.#mail(box, x, format, [])) });
  }

  /** What changes a mailbox. A label that is there cannot be made again, and one that is not there cannot be set. */
  change(box: MailBox, path: string, body: JsonObject): Answer {
    if (path === '/labels') {
      const name = body['name'] as string;
      if (box.labels.some((l) => l.toLowerCase() === name.toLowerCase()))
        return no(409, 'ABORTED', 'aborted');
      box.labels.push(name);
      return json({ id: idOf(box, name), name });
    }
    const m = box.find(/^\/messages\/([^/]+)\/modify$/.exec(path)?.[1] ?? '');
    if (m === undefined) return notFound();
    const listed = (v: Json | undefined): string[] => (Array.isArray(v) ? (v as string[]) : []);
    const [add, remove] = [listed(body['addLabelIds']), listed(body['removeLabelIds'])];
    const nameOf = (id: string): string | undefined => box.labels.find((l) => idOf(box, l) === id);
    const isKnown = (id: string): boolean => id === 'INBOX' || id === 'TRASH' || nameOf(id) !== undefined;
    if (![...add, ...remove].every(isKnown)) return badRequest();
    const names = (ids: string[]): string[] => ids.flatMap((id) => nameOf(id) ?? []);
    m.labels = [...new Set([...m.labels, ...names(add)])].filter((l) => !names(remove).includes(l));
    // To Google a mail that comes back is a change of its labels and no new mail.
    if (add.includes('INBOX')) m.folder = 'inbox';
    if (remove.includes('INBOX') && m.folder === 'inbox') m.folder = 'archive';
    if (remove.includes('TRASH') && m.folder === 'bin') m.folder = 'archive';
    if (add.includes('TRASH')) m.folder = 'bin';
    return json({ id: m.id, threadId: m.thread, labelIds: labelsOf(box, m) });
  }

  #list(box: MailBox, q: Query): Answer {
    const labels = q.getAll('labelIds');
    const words = q.get('q') ?? '';
    const max = Number(q.get('maxResults') ?? 100);
    if (!(max >= 1 && max <= 500)) return badRequest();
    const all = box.list(
      (m) =>
        labels.every((l) => labelsOf(box, m).includes(l)) &&
        (!isAway(m) || labels.length > 0) &&
        finds(words, m),
    );
    const token = q.get('pageToken');
    if (token === null && box.emptyFirst && all.length > 0)
      return json({ nextPageToken: 'from-0', resultSizeEstimate: all.length });
    const at = Number(token?.replace('from-', '') ?? 0);
    const size = Math.min(max, box.page);
    const page = all.slice(at, at + size);
    return json({
      // Without a find the list itself is left out, too.
      ...(page.length === 0 ? {} : { messages: page.map((m) => ({ id: m.id, threadId: m.thread })) }),
      ...(at + size < all.length ? { nextPageToken: `from-${at + size}` } : {}),
      resultSizeEstimate: all.length,
    });
  }

  #history(box: MailBox, q: Query): Answer {
    const start = Number(q.get('startHistoryId'));
    if (Number.isNaN(start)) return badRequest();
    if (start < box.knownFrom) return notFound();
    const all = box.came.filter((x) => x.n > start);
    const at = Number(q.get('pageToken')?.replace('from-', '') ?? 0);
    const page = all.slice(at, at + box.page);
    const history = page.map(({ n, id }) => {
      const m = box.find(id);
      const message = {
        id,
        threadId: m?.thread ?? id,
        labelIds: m === undefined ? ['INBOX'] : labelsOf(box, m),
      };
      return { id: String(n), messages: [message], messagesAdded: [{ message }] };
    });
    return json({
      ...(history.length === 0 ? {} : { history }),
      ...(at + box.page < all.length ? { nextPageToken: `from-${at + box.page}` } : {}),
      historyId: String(box.now),
    });
  }

  #mail(box: MailBox, m: Mail, format: string, wanted: string[]): JsonObject {
    const head = {
      ...{ id: m.id, threadId: m.thread, labelIds: labelsOf(box, m), internalDate: String(m.at) },
      snippet: previewOf(m).replaceAll('&', '&amp;').replaceAll("'", '&#39;').replaceAll('<', '&lt;'),
    };
    if (format === 'minimal') return head;
    const payload = this.#payload(m);
    if (format === 'full') return { ...head, payload };
    const { mimeType, headers } = payload;
    const names = wanted.map((w) => w.toLowerCase());
    return {
      ...head,
      payload: { mimeType, headers: headers.filter((h) => names.includes(h.name.toLowerCase())) },
    };
  }
  #payload(m: Mail): JsonObject & { mimeType: string; headers: { name: string; value: string }[] } {
    const texts = [
      ...(m.text === undefined ? [] : [{ type: 'text/plain', data: Buffer.from(m.text), charset: 'utf-8' }]),
      ...(m.html === undefined ? [] : [{ type: 'text/html', data: Buffer.from(m.html), charset: 'utf-8' }]),
      ...(m.bytes === undefined ? [] : [{ type: 'text/plain', ...m.bytes }]),
    ];
    const textPart = (t: (typeof texts)[number], partId: string): JsonObject => ({
      ...{ partId, mimeType: t.type, filename: '' },
      headers: [{ name: 'Content-Type', value: `${t.type}; charset="${t.charset}"` }],
      body: this.#body(m, partId, t.data, t.data.length <= this.inlineMost),
    });
    const isMixed = m.files.length > 0;
    const inner = isMixed ? '0' : '';
    const alternatives = texts.map((t, i) =>
      textPart(t, texts.length === 1 ? inner || '0' : `${inner}${inner && '.'}${i}`),
    );
    const text: JsonObject =
      texts.length === 1
        ? (alternatives[0] ?? {})
        : {
            ...{ partId: inner, mimeType: 'multipart/alternative', filename: '', headers: [] },
            ...{ body: { size: 0 }, parts: alternatives },
          };
    const files = m.files.map((f, i): JsonObject => {
      const partId = String(i + 1);
      const how = f.inline === true ? 'inline' : 'attachment';
      return {
        ...{ partId, mimeType: f.type, filename: f.name },
        headers: [
          { name: 'Content-Type', value: `${f.type}; name="${f.line ?? f.name}"` },
          ...(f.contentId === undefined
            ? [{ name: 'Content-Disposition', value: `${how}; filename="${f.line ?? f.name}"` }]
            : [{ name: 'Content-ID', value: `<${f.contentId}>` }]),
        ],
        body: this.#body(m, partId, f.data, false),
      };
    });
    const mimeType = isMixed ? 'multipart/mixed' : (text['mimeType'] as string);
    const headers = [
      ...m.headers.map(([name, value]) => ({ name, value })),
      ...(hasId(m) ? [] : [{ name: 'Message-ID', value: ownId(m) }]),
      { name: 'From', value: m.from },
      { name: 'To', value: m.to.join(', ') },
      ...(m.cc.length === 0 ? [] : [{ name: 'Cc', value: m.cc.join(', ') }]),
      ...(m.replyTo === undefined ? [] : [{ name: 'Reply-To', value: m.replyTo }]),
      { name: 'Subject', value: m.subject },
      { name: 'Content-Type', value: ofText(text, isMixed) },
    ];
    if (!isMixed) return { ...text, partId: '', mimeType, filename: '', headers };
    return { ...{ partId: '', mimeType, filename: '', headers }, body: { size: 0 }, parts: [text, ...files] };
  }
  #body(m: Mail, partId: string, data: Uint8Array, isHere: boolean): JsonObject {
    if (isHere) return { size: data.length, data: b64(data) };
    const attachmentId = `file-${this.#files.size + 1}-${partId.replaceAll('.', '_')}`;
    this.#files.set(`${m.id} ${attachmentId}`, data);
    return { size: data.length, attachmentId };
  }
}
const withoutBytes = (o: JsonObject): JsonObject =>
  JSON.parse(JSON.stringify(o, (k, v: unknown) => (k === 'data' ? undefined : v))) as JsonObject;
function ofText(text: JsonObject, isMixed: boolean): string {
  if (isMixed) return 'multipart/mixed; boundary="b1"';
  const [own] = (text['headers'] ?? []) as { value: string }[];
  return own?.value ?? 'multipart/alternative; boundary="b2"';
}
