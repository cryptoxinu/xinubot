import type { Labels, SendTarget } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { confirmedAudience, parseHandle, shownHandle, sourceRef } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { pickAccount } from './from-account.ts';
import { lineOf } from './headers.ts';
import { type MailConnector, configOf, mailRow, ownOf, reasonIn } from './index.ts';
import { cutText } from './message.ts';
import { ownLastTo } from './own-last.ts';
import { mostWrittenTo } from './people.ts';
import { type SampleGroup, samplesByAudience } from './sampler.ts';
import { plainBlock } from './signature.ts';
import type { MailRef, Whole } from './types.ts';

// What the writer of drafts (L13a) asks of a channel, answered for mail. Its forms stand in `voices/ports.ts`, which is
// not merged yet, so they are written down here once more; TypeScript compares them by what is in them, and the one line
// each that registers these objects comes with the join.

export interface VoiceAccount {
  id: string;
  kind: string;
  label: string;
}
export type VoiceThread = { channel: string; account: string } & Record<string, string>;
export interface VoiceExcerpt {
  text: string;
  origin: 'untrusted';
  labels: Labels;
  conversation: string;
  subject?: string;
  newest: { id: string; own: boolean; at: number; text: string };
  newestIncomingId: string | null;
}
export interface VoiceRecipient {
  kind: 'to' | 'cc' | 'bcc';
  handle: string;
}
export interface VoiceAttachment {
  name: string;
  sha256: string;
  size?: number;
}
export interface VoiceParts {
  mail: MailConnector;
  store: () => Store;
  clock: Clock;
  mask: MaskSecrets;
}

const MOST_IN_THREAD = 50;
/** Fewer than any language has on average, so that the text never takes more than it was given. */
const CHARS_A_TOKEN = 3;
/** What "answer" is called in the subjects of the mail programs of other countries. */
const ANSWERS = /^\s*(?:(?:re|aw|antw|antwort|sv|vs|rv|res|ref|odp|ynt|r)(?:\[\d+\]|\(\d+\))?\s*:\s*)+/i;

export const replySubject = (subject: string): string => `Re: ${subject.replace(ANSWERS, '').trim()}`.trim();

const refOf = (thread: VoiceThread): MailRef => {
  const { channel, account, threadId, messageId } = thread;
  if (channel !== 'mail' || threadId === undefined || messageId === undefined)
    throw new XinuError('invalid_argument', 'a thread of mail is named by its whole ref', {
      field: 'thread',
    });
  return { account, threadId, messageId };
};
const rowOf = (p: Pick<VoiceParts, 'store'>, id: string): Account => p.store().readTx((r) => mailRow(r, id));

/** Reads the thread that a draft answers, and how the owner wrote to the same people before (rule 18). */
export const mailThreads = (p: VoiceParts) => ({
  async excerpt(thread: VoiceThread, maxTokens: number): Promise<VoiceExcerpt> {
    const ref = refOf(thread);
    const a = rowOf(p, ref.account);
    const all = await p.mail.wholeThread(a, ref, MOST_IN_THREAD);
    // The mail that is named must be of this thread of this account, and of no other one.
    if (!all.some((w) => w.id === ref.messageId)) await p.mail.whole(a, ref);
    const newest = all.at(-1);
    if (newest === undefined) throw new XinuError('not_found', 'there is no such mail in this account');
    const textOf = (w: Whole): string => p.mail.message(a, w).text;
    const isOwn = (w: Whole): boolean => w.sent;
    return {
      text: within(
        all.map((w) => `${headLine(p, a, w)}\n${textOf(w)}`),
        maxTokens * CHARS_A_TOKEN,
      ),
      origin: 'untrusted',
      labels: {
        ...{ spaces: [a.space], private: true, untrusted: true },
        privateSources: [sourceRef(a.id, ref.threadId)],
      },
      conversation: ref.threadId,
      subject: p.mail.message(a, newest).subject,
      newest: { id: newest.id, own: isOwn(newest), at: newest.date, text: textOf(newest) },
      newestIncomingId: all.findLast((w) => !isOwn(w))?.id ?? null,
    };
  },
  async ownLast(account: VoiceAccount, to: string[], thread?: VoiceThread): Promise<string[]> {
    const a = rowOf(p, account.id);
    try {
      return await ownLastTo(p.mail, a, to, {
        ...{ now: p.clock.now(), mask: p.mask },
        ...(thread === undefined ? {} : { ref: refOf(thread) }),
      });
    } catch (e) {
      // They only make a draft sound more like the owner. A service that is busy must not keep it from being written.
      const isBusy = e instanceof XinuError && (e.code === 'provider_error' || e.code === 'timeout');
      if (isBusy || reasonIn(e) === 'server_unreachable') return [];
      throw e;
    }
  },
});
const headLine = (p: VoiceParts, a: Account, w: Whole): string => {
  const day = new Date(w.date).toISOString().slice(0, 'YYYY-MM-DD HH:MM'.length).replace('T', ' ');
  return `[${day}, ${w.sent ? 'the owner' : p.mail.summary(a, w).from}]`;
};
/** The newest whole, and of the older ones what still fits, in the order in which they came. */
function within(texts: readonly string[], most: number): string {
  const out: string[] = [];
  let left = most;
  for (const text of texts.toReversed()) {
    if (left <= 0) break;
    out.unshift(cutText(text, left));
    left -= text.length;
  }
  return [
    ...(out.length < texts.length ? [`[${texts.length - out.length} older mails are left out]`] : []),
    ...out,
  ].join('\n\n');
}

/** Makes the target of a mail out of what the owner and code have chosen. Nothing here can send it. */
export const mailTargets = (p: VoiceParts) => ({
  channel: 'mail' as const,
  fits: (handle: string): boolean => parseHandle('email', handle) !== null,
  async build(
    account: VoiceAccount,
    to: VoiceRecipient[],
    subject?: string,
    thread?: VoiceThread,
    attachments: VoiceAttachment[] = [],
  ): Promise<SendTarget> {
    const of = (kind: VoiceRecipient['kind']): string[] => [
      ...new Set(to.filter((r) => r.kind === kind).map((r) => addressOf(r.handle))),
    ];
    const rest = {
      ...{ channel: 'mail' as const, account: account.id },
      ...{ to: of('to'), cc: of('cc'), bcc: of('bcc') },
      attachments: attachments.map(({ name, sha256, size }) => ({
        ...{ name, sha256 },
        ...(size === undefined ? {} : { size }),
      })),
    };
    if (thread === undefined) return { ...rest, subject: lineOf(subject ?? '', 2000) };
    const ref = refOf(thread);
    if (ref.account !== account.id)
      throw new XinuError('invalid_argument', 'a reply goes out from the account that got the mail');
    // Read again rather than believed: the subject of the thread is that of the mail that is answered.
    const answered = await p.mail.whole(rowOf(p, ref.account), ref);
    return {
      ...{ ...rest, subject: replySubject(answered.subject) },
      replyTo: { threadId: ref.threadId, messageId: ref.messageId },
    };
  },
  /** The block that the provider keeps for this account, as plain text. Null where no program may read it. */
  async signature(account: VoiceAccount): Promise<string | null> {
    const a = rowOf(p, account.id);
    const html = await p.mail.at(a, (b, c) => b.signature(c, configOf(a).address ?? ''));
    return html === null ? null : plainBlock(html);
  },
  /** The account from which a new mail goes when nobody named one. The writer of drafts asks before it asks the owner. */
  choose(accounts: readonly VoiceAccount[], to: readonly string[]): Promise<string | null> {
    const rows = accounts.map((a) => rowOf(p, a.id));
    return pickAccount(p.mail, rows, to, { now: p.clock.now() }).then((a) => a?.id ?? null);
  },
  /** What the card must say when an answer would go somewhere else than to whoever wrote (rule 18). */
  async warning(thread: VoiceThread): Promise<string | null> {
    const ref = refOf(thread);
    const a = rowOf(p, ref.account);
    const w = await p.mail.whole(a, ref);
    const others = w.replyTo.filter(
      ({ handle }) => handle.value !== w.from?.handle.value && !ownOf(a).includes(handle.value),
    );
    if (others.length === 0 || w.sent) return null;
    const shown = others.map(({ handle }) => shownHandle(handle)).join(', ');
    return `This mail asks for answers to ${shown}, which is not who wrote it. The draft goes to the sender.`;
  },
});
function addressOf(handle: string): string {
  const h = parseHandle('email', handle);
  if (h === null) throw new XinuError('invalid_argument', 'this is no mail address', { field: 'recipients' });
  return h.value;
}

/** Whom the owner writes to most, by the headers of what they sent (rule 39). */
export const peopleWrittenTo = (p: VoiceParts) => ({
  top: (account: VoiceAccount, since: number, limit: number) =>
    mostWrittenTo(p.mail, rowOf(p, account.id), { since, limit, mask: p.mask }),
});

/**
 * The owner's own mails of a time, for `importSamples`. Nobody calls it by itself: it runs when the owner asks for it, and
 * what comes of it are proposals.
 */
export const mailSamples =
  (p: VoiceParts) =>
  (
    account: VoiceAccount,
    o: { since: number; limit: number; signal?: AbortSignal },
  ): Promise<SampleGroup[]> => {
    const a = rowOf(p, account.id);
    const audienceOf = (handle: string): string | null =>
      p.store().readTx((r) => confirmedAudience(r, a.space, handle));
    return samplesByAudience(p.mail, a, { ...o, mask: p.mask, audienceOf });
  };
