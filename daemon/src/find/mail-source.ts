import {
  type FoundFile,
  type MailConnector,
  type MailQuery,
  type MailRef,
  isMail,
} from '../connectors/mail/index.ts';
import { sourceRef } from '../connections/registry.ts';
import type { Account } from '../connections/types.ts';
import { XinuError } from '../errors.ts';
import type { BlobStore } from '../store/blobs.ts';
import { type Question, accountSource, accountsOf, asking, labelOf, labelsOf } from './account-source.ts';
import { kindOf } from './kinds.ts';
import type { Store } from '../store/index.ts';
import type { Asked, Asker, FileSource, SourceHit } from './types.ts';
import { wordsIn } from './words.ts';
import { insideQuotes } from '../policy/outside-name.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Mails whose files are looked at. */
const MOST_MAILS = 20;
/** The logo under a letter is no file that anybody looks for. */
const SMALL_PICTURE = 20_000;
/** What a mail program adds by itself. */
const BY_ITSELF = /pkcs7|pgp-(?:signature|encrypted)|^text\/calendar|ms-tnef/;

export interface MailSourceParts {
  store: () => Store;
  isOn: () => Promise<boolean>;
  mail: () => Pick<MailConnector, 'attachments' | 'attachment' | 'at'>;
  blobs: () => Pick<BlobStore, 'put'>;
  /** Throws `disk_low` when no file may be kept now. */
  room: () => void;
}

/** The files that lie in mails: one place for each mailbox of the space of this run. No text and no file is read. */
export const mailSources = (p: MailSourceParts, a: Asker): FileSource[] =>
  accountsOf(p.store(), a.space, 'mail')
    .filter(isMail)
    .map((account) => {
      const about = { id: `mail:${account.id}`, label: labelOf(p.store(), 'Your mail', account), account };
      return mailSource(p, about);
    });

function mailSource(p: MailSourceParts, about: { id: string; label: string; account: Account }): FileSource {
  const { account } = about;
  const look = (ref: string, signal: AbortSignal): Promise<FoundFile | null> => {
    const { mail: at, id } = readRef(account.id, ref);
    return p.mail().attachment(account, at, id, { signal });
  };
  return accountSource(about, {
    isOn: p.isOn,
    async search(q, { limit, signal }) {
      const got = await asking(q, async (one) => {
        const files = await p.mail().attachments(account, queryOf(q, one), MOST_MAILS, { signal });
        const hits = files.filter((f) => isMeant(f, q)).map((f) => hitOf(account, f, one, q));
        return { hits, truncated: new Set(files.map((f) => f.ref.messageId)).size >= MOST_MAILS };
      });
      // A mail with thirty pictures pushes out no file that has the name that was asked for.
      const isNamed = (h: SourceHit): number => (h.matched.includes('name') ? 1 : 0);
      const hits = got.hits.toSorted((x, y) => isNamed(y) - isNamed(x));
      return {
        ...{ hits: hits.slice(0, limit), coverage: 'content' },
        truncated: got.truncated || hits.length > limit,
      };
    },
    async check(ref, signal) {
      const file = await look(ref, signal);
      return file === null ? null : { size: file.size };
    },
    async fetch(ref, { maxBytes, signal }) {
      const { mail: at, id } = readRef(account.id, ref);
      const file = await look(ref, signal);
      if (file === null) throw new XinuError('not_found', 'this mail has no such file');
      p.room();
      const data = await p
        .mail()
        .at(account, (b, c) => b.attachment(c, at.messageId, id, maxBytes), { signal });
      const labels = labelsOf(account.space, sourceRef(account.id, at.threadId));
      const mediaType = /^[a-z]+\/[a-z0-9.+-]{1,100}$/.test(file.mediaType)
        ? file.mediaType
        : 'application/octet-stream';
      const { sha256: blob } = await p
        .blobs()
        .put(once(data), { mediaType, origin: 'untrusted', labels, maxBytes });
      return { blob, labels };
    },
  });
}
// eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
async function* once(data: Uint8Array): AsyncGenerator<Uint8Array> {
  yield data;
}

function queryOf(q: Asked, { words, isNarrow }: Question): MailQuery {
  const day = (text: string, plus: number): string =>
    new Date(Date.parse(text) + plus * DAY_MS).toISOString().slice(0, 10);
  const { from, to } = q.days;
  return {
    ...(words.length === 0 ? {} : { text: words.join(' ') }),
    ...(isNarrow && q.who !== undefined ? { from: q.who } : {}),
    // A day more on each side, for the day of the service is not that of the owner. Code compares the moments.
    ...(isNarrow && from !== undefined ? { after: day(from, -1) } : {}),
    ...(isNarrow && to !== undefined ? { before: day(to, 2) } : {}),
  };
}
function isMeant(f: FoundFile, q: Asked): boolean {
  if (BY_ITSELF.test(f.mediaType)) return false;
  const isSmall = f.mediaType.startsWith('image/') && f.size < SMALL_PICTURE;
  return !isSmall || wordsIn(q.words, f.name).some;
}
function hitOf(account: Account, f: FoundFile, one: Question, q: Asked): SourceHit {
  const { all, some } = wordsIn(q.words, f.name);
  const kind = kindOf(f.mediaType === 'application/octet-stream' ? typeByName(f.name) : f.mediaType);
  const [to = ''] = f.to;
  // The service says of the mail that it holds every word, and not of which of its files that is true.
  const holds = one.isWhole && q.words.length > 0 && !all;
  return {
    ...{ ref: refOf(f.ref, f.id), name: f.name, kind, size: f.size },
    dates: f.sent ? { sent: f.date } : { received: f.date },
    folder: `${f.sent ? `sent to ${nameOf(to)}` : `from ${nameOf(f.from)}`}, “${insideQuotes(f.subject)}”`,
    who: f.sent ? `you, to ${to}` : f.from,
    matched: [...(some ? (['name'] as const) : []), ...(holds ? (['content'] as const) : [])],
    // A picture that lies beside a letter is seldom what the letter is about.
    holdsAll: holds && (kind !== 'picture' || q.kinds.includes('picture')),
    labels: labelsOf(account.space, sourceRef(account.id, f.ref.threadId)),
  };
}
/** Many programs call every file a stream of bytes. Only then does its name say of what kind it is. */
const TYPES: Readonly<Record<string, string>> = {
  ...{ pdf: 'application/pdf', doc: 'application/msword', docx: 'application/msword', odt: 'text/plain' },
  ...{ xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.ms-excel', csv: 'text/csv' },
  ...{ ofx: 'application/x-ofx', qfx: 'application/x-ofx' },
  ...{ ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.ms-powerpoint' },
  ...{ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', zip: 'application/zip' },
};
const typeByName = (name: string): string =>
  TYPES[/\.([a-z]{3,4})$/i.exec(name)?.[1]?.toLowerCase() ?? ''] ?? 'application/octet-stream';
/** "Mara Voss <mara@example.com>" without the address, where there is a name. */
const nameOf = (who: string): string => /^\s*"?([^"<]+?)"?\s*</.exec(who)?.[1] ?? who;

const refOf = (r: MailRef, id: string): string =>
  [r.threadId, r.messageId, id].map(encodeURIComponent).join('/');
function readRef(account: string, ref: string): { mail: MailRef; id: string } {
  const [threadId = '', messageId = '', id = ''] = ref.split('/').map(decodeURIComponent);
  return { mail: { account, threadId, messageId }, id };
}
