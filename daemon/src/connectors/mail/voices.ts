import type { SendTarget } from '@xinu/proto';
import type { Account, Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { PeopleSource, SampleSource, TargetBuilder, ThreadSource, Waiting } from '../../voices/ports.ts';
import type {
  Account as VoiceAccount,
  Attachment,
  Excerpt,
  Recipient,
  ThreadRef,
} from '../../voices/types.ts';
import { unanswered } from '../../voices/unanswered.ts';
import { confirmedAudience, parseHandle, sourceRef } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { asSent } from './as-sent.ts';
import { botOf, ownersOf } from './bots-own.ts';
import { pickAccount } from './from-account.ts';
import { type MailConnector, configOf, mailRow, ownOf, reasonIn } from './index.ts';
import { cutText } from './message.ts';
import { ownLastTo } from './own-last.ts';
import { mostWrittenTo } from './people.ts';
import { samplesByAudience } from './sampler.ts';
import { plainBlock } from './signature.ts';
import type { Head, MailBackend, MailRef, Whole } from './types.ts';

// What the writer of drafts (L13a) asks of a channel, answered for mail.

export interface VoiceParts {
  mail: MailConnector;
  store: () => Store;
  clock: Clock;
  mask: MaskSecrets;
}

const MOST_IN_THREAD = 50;
/** Of one person, for what still waits for an answer: so many of their newest mails, in so many talks. */
const MOST_LATELY = 20;
const MOST_TALKS = 8;
const LATELY_MS = 30 * 24 * 60 * 60_000;
/** Fewer than any language has on average, so that the text never takes more than it was given. */
const CHARS_A_TOKEN = 3;
/** What "answer" is called in the subjects of the mail programs of other countries. */
const ANSWERS = /^\s*(?:(?:re|aw|antw|antwort|sv|vs|rv|res|ref|odp|ynt|r)(?:\[\d+\]|\(\d+\))?\s*:\s*)+/i;

export const replySubject = (subject: string): string => `Re: ${subject.replace(ANSWERS, '').trim()}`.trim();

const refOf = (thread: ThreadRef): MailRef => {
  const { channel, account, threadId, messageId } = thread;
  if (channel !== 'mail' || threadId === undefined || messageId === undefined)
    throw new XinuError('invalid_argument', 'a thread of mail is named by its whole ref', {
      field: 'thread',
    });
  return { account, threadId, messageId };
};
const rowOf = (p: Pick<VoiceParts, 'store'>, id: string): Account => p.store().readTx((r) => mailRow(r, id));

/** Reads the thread that a draft answers, and how the owner wrote to the same people before (rule 18). */
export const mailThreads = (p: VoiceParts): ThreadSource => ({
  async excerpt(thread, maxTokens, _by, forAnswer): Promise<Excerpt> {
    const ref = refOf(thread);
    const a = rowOf(p, ref.account);
    const history = await p.mail.wholeThread(a, ref, MOST_IN_THREAD);
    // The mail that is named must be of this thread of this account, and of no other one.
    if (!history.some((w) => w.id === ref.messageId)) await p.mail.whole(a, ref);
    const newest = history.at(-1);
    if (newest === undefined) throw new XinuError('not_found', 'there is no such mail in this account');
    const textOf = (w: Whole): string => p.mail.message(a, w).text;
    const isOwn = (w: Whole): boolean => w.sent;
    const last = history.findLast((w) => !isOwn(w));
    const shared = forAnswer === true ? sharedMail(a, history, last) : history;
    // Some services, including IMAP, cannot prove From. Only this one message may go into a review draft.
    const unproved = last === newest && !shared.includes(newest) && !newest.draft && !newest.away;
    const all = unproved ? [newest] : shared;
    const visible = all.includes(newest);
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
      ...(unproved ? { unprovedSender: true as const } : {}),
      ...(visible ? { subject: p.mail.message(a, newest).subject } : {}),
      newest: { id: newest.id, own: isOwn(newest), at: newest.date, text: visible ? textOf(newest) : '' },
      people: [
        ...new Set(
          all.flatMap((w) => [w.from, ...w.to, ...w.cc].flatMap((x) => (x === null ? [] : [x.handle.value]))),
        ),
      ].filter((h) => !ownOf(a).includes(h)),
      newestIncomingId: last !== undefined && all.includes(last) ? last.id : null,
      unanswered: unanswered(all, isOwn).map((w) => ({ id: w.id, text: textOf(w), ...writerOf(a, w) })),
      ...answerOf(a, last !== undefined && all.includes(last) ? last : undefined),
    };
  },
  async ownLast(account: VoiceAccount, to: string[], thread?: ThreadRef): Promise<string[]> {
    const a = rowOf(p, account.id);
    // From there the bot writes, and not the owner.
    if (p.store().readTx((r) => botOf(r, a.id)) !== null) return [];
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
  async waiting(account: VoiceAccount, to: string[]): Promise<Waiting[]> {
    const a = rowOf(p, account.id);
    const own = ownOf(a);
    const all = [...new Set(to.map((h) => parseHandle('email', h)?.value ?? h))].filter(
      (h) => !own.includes(h),
    );
    const since = p.clock.now() - LATELY_MS;
    const found = await p.mail.at(a, async (b, c) => {
      const out: Whole[] = [];
      for (const from of all) out.push(...(await waitingFrom(b, c, from, since)));
      return out;
    });
    return found.map((w) => ({
      text: p.mail.message(a, w).text,
      thread: { channel: 'mail', account: a.id, threadId: w.threadId, messageId: w.id },
      ...(w.from === null ? {} : { from: w.from.handle.value }),
    }));
  },
});
/** A thread can change readers. Never fall back to answering an older mail if the latest author is unproved. */
function sharedMail(a: Account, history: Whole[], last: Whole | undefined): Whole[] {
  const own = ownOf(a);
  const proven = (w: Whole): boolean => {
    if (w.from === null || w.draft || w.away) return false;
    const from = w.from.handle.value;
    if (w.sent) return own.includes(from);
    return (
      w.authenticated === 'pass' && !own.includes(from) && w.replyTo.every((p) => p.handle.value === from)
    );
  };
  if (last === undefined || !proven(last)) return [];
  const readers = (w: Whole): string[] => answerOf(a, w).answer?.people.map((p) => p.handle) ?? [];
  const audience = new Set(readers(last));
  return history.filter((w) => {
    if (!proven(w)) return false;
    const seen = readers(w);
    return seen.length === audience.size && seen.every((h) => audience.has(h));
  });
}
/** Who wrote it and whoever it went to, less the owner. One without an author is answered by nobody. */
function answerOf(a: Account, w: Whole | undefined): Pick<Excerpt, 'answer'> {
  if (w === undefined || w.from === null) return {};
  const to = new Set([w.from, ...w.to].map((x) => x.handle.value));
  const cc = new Set(w.cc.map((x) => x.handle.value)).difference(to);
  const but = (all: ReadonlySet<string>): string[] => [...all].filter((h) => !ownOf(a).includes(h));
  return {
    answer: {
      ref: { channel: 'mail', account: a.id, threadId: w.threadId, messageId: w.id },
      people: [
        ...but(to).map((handle) => ({ handle, kind: 'to' as const })),
        ...but(cc).map((handle) => ({ handle, kind: 'cc' as const })),
      ],
    },
  };
}
/**
 * What one address wrote lately that has no answer of the owner in its thread. How a mail names its sender is enough here:
 * what is found keeps a draft back and lets nothing go.
 */
async function waitingFrom(b: MailBackend, c: Credentials, from: string, since: number): Promise<Whole[]> {
  const after = new Date(since).toISOString().slice(0, 'YYYY-MM-DD'.length);
  const heads = await b.search(c, { from, after }, MOST_LATELY);
  const isTheirs = (h: Head): boolean => !h.sent && !h.away && h.from?.handle.value === from;
  const found: Whole[] = [];
  for (const id of [...new Set(heads.filter(isTheirs).map((h) => h.threadId))].slice(0, MOST_TALKS))
    found.push(...unanswered(await b.thread(c, id, MOST_IN_THREAD), (w) => w.sent).filter(isTheirs));
  return found.sort((x, y) => x.date - y.date);
}
/** Of a mail that names no address of somebody else nobody knows who wrote it. */
function writerOf(a: Account, { from, replyTo }: Whole): { from?: string[] } {
  const own = ownOf(a);
  if (from === null || own.includes(from.handle.value)) return {};
  const all = [from, ...replyTo].map((p) => p.handle.value);
  return { from: [...new Set(all)].filter((h) => !own.includes(h)) };
}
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
export const mailTargets = (p: VoiceParts): Required<Omit<TargetBuilder, 'nameOf'>> => ({
  channel: 'mail',
  fits: (handle: string): boolean => parseHandle('email', handle) !== null,
  async build(
    account: VoiceAccount,
    to: Recipient[],
    subject?: string,
    thread?: ThreadRef,
    attachments: Attachment[] = [],
  ): Promise<SendTarget> {
    const of = (kind: Recipient['kind']): string[] => [
      ...new Set(to.filter((r) => r.kind === kind).map((r) => addressOf(r.handle))),
    ];
    const rest = {
      ...{ channel: 'mail' as const, account: account.id },
      from: await p.mail.from(rowOf(p, account.id)),
      ...{ to: of('to'), cc: of('cc'), bcc: of('bcc') },
      attachments: attachments.map(({ name, sha256, size }) => ({
        ...{ name, sha256 },
        ...(size === undefined ? {} : { size }),
      })),
    };
    // As it leaves, so that the card shows nothing else.
    if (thread === undefined) return asSent({ ...rest, subject: subject ?? '' });
    const ref = refOf(thread);
    if (ref.account !== account.id)
      throw new XinuError('invalid_argument', 'a reply goes out from the account that got the mail');
    // Read again rather than believed: the subject of the thread is that of the mail that is answered.
    const answered = await p.mail.whole(rowOf(p, ref.account), ref);
    return asSent({
      ...{ ...rest, subject: replySubject(answered.subject) },
      replyTo: { threadId: ref.threadId, messageId: ref.messageId },
    });
  },
  /** The block that the provider keeps for this account, as plain text. Null where no program may read it. */
  async signature(account: VoiceAccount): Promise<string | null> {
    const a = rowOf(p, account.id);
    const html = await p.mail.at(a, (b, c) => b.signature(c, configOf(a).address ?? ''));
    return html === null ? null : plainBlock(html);
  },
  /** The account from which a new mail goes when nobody named one. The writer of drafts asks before it asks the owner. */
  choose(accounts: readonly VoiceAccount[], to: readonly string[]): Promise<string | null> {
    // The own address of a bot is taken only where somebody names it, or where there is no other.
    const own = p.store().readTx((r) => ownersOf(r, accounts));
    const rows = (own.length > 0 ? own : accounts).map((a) => rowOf(p, a.id));
    return pickAccount(p.mail, rows, to, { now: p.clock.now() }).then((a) => a?.id ?? null);
  },
  /**
   * A `Reply-To` that names somebody else than who wrote it (rule 18): of the mail that is answered, and of the newest one
   * that came in, whichever of them the bot has named.
   */
  async answersTo(thread: ThreadRef): Promise<string[]> {
    const ref = refOf(thread);
    const a = rowOf(p, ref.account);
    const all = await p.mail.wholeThread(a, ref, MOST_IN_THREAD);
    const named = all.find((w) => w.id === ref.messageId) ?? (await p.mail.whole(a, ref));
    const found = [named, all.findLast((w) => !w.sent)].flatMap((w) =>
      w === undefined || w.sent
        ? []
        : w.replyTo.map(({ handle }) => handle.value).filter((v) => v !== w.from?.handle.value),
    );
    return [...new Set(found)].filter((v) => !ownOf(a).includes(v));
  },
});
function addressOf(handle: string): string {
  const h = parseHandle('email', handle);
  if (h === null) throw new XinuError('invalid_argument', 'this is no mail address', { field: 'recipients' });
  return h.value;
}

/** Whom the owner writes to most, by the headers of what they sent (rule 39). What a bot has sent says nothing of that. */
export const peopleWrittenTo = (p: VoiceParts): PeopleSource => ({
  isOwners: (r, account: VoiceAccount) => botOf(r, account.id) === null,
  top: (account: VoiceAccount, since: number, limit: number) =>
    mostWrittenTo(p.mail, rowOf(p, account.id), { since, limit, mask: p.mask }),
});

/** The owner's own mails of a time, by who they were written to. What comes of them are proposals (rule 19). */
export const mailSamples =
  (p: VoiceParts): SampleSource =>
  (account, o) => {
    const a = rowOf(p, account.id);
    if (p.store().readTx((r) => botOf(r, a.id)) !== null)
      throw new XinuError(
        'unsupported',
        'this mailbox is the own address of a bot, so nothing in it shows how you write',
      );
    const audienceOf = (handle: string): string | null =>
      p.store().readTx((r) => confirmedAudience(r, a.space, handle));
    return samplesByAudience(p.mail, a, { ...o, mask: p.mask, audienceOf });
  };
