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
import { Readings, RecentLook } from '../shared/recent-look.ts';
import { asSent } from './as-sent.ts';
import { botOf, ownersOf } from './bots-own.ts';
import { pickAccount } from './from-account.ts';
import { type MailConnector, configOf, mailRow, ownOf, reasonIn } from './index.ts';
import { cutText } from './message.ts';
import { ownLastTo } from './own-last.ts';
import { mostWrittenTo } from './people.ts';
import { samplesByAudience } from './sampler.ts';
import { plainBlock } from './signature.ts';
import type { MailBackend, MailRef, Whole } from './types.ts';

// What the writer of drafts (L13a) asks of a channel, answered for mail.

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

const refOf = (thread: ThreadRef): MailRef => {
  const { channel, account, threadId, messageId } = thread;
  if (channel !== 'mail' || threadId === undefined || messageId === undefined)
    throw new XinuError('invalid_argument', 'a thread of mail is named by its whole ref', {
      field: 'thread',
    });
  return { account, threadId, messageId };
};
const rowOf = (p: Pick<VoiceParts, 'store'>, id: string): Account => p.store().readTx((r) => mailRow(r, id));

type Timed = { at: number; message: Waiting };
const HTTP_REQUESTS = 96;
const IMAP_COMMANDS = 160;
const allowance = (b: MailBackend): number => (b.id === 'imap' ? IMAP_COMMANDS : HTTP_REQUESTS);
/** Reads the thread that a draft answers, and how the owner wrote to the same people before (rule 18). */
export const mailThreads = (p: VoiceParts, kept = new Readings<Timed[]>()): ThreadSource => ({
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
    const forReaders = (page: Whole[]): Whole[] => (forAnswer ? sharedMail(a, page, last) : page);
    const shared = forReaders(history);
    // Some services, including IMAP, cannot prove From. Only this one message may go into a review draft.
    const unproved = last === newest && !shared.includes(newest) && !newest.draft && !newest.away;
    const all = unproved ? [newest] : shared;
    const visible = all.includes(newest);
    const asQuestion = (w: Whole): Excerpt['unanswered'][number] => ({
      id: w.id,
      text: textOf(w),
      ...writerOf(a, w),
    });
    // Page back to the owner's reply in the whole thread. Only then choose what these readers saw.
    const waiting = unanswered(history, isOwn);
    let incoming = all.filter((w) => !isOwn(w)).map(asQuestion);
    let questions = waiting.filter((w) => all.includes(w)).map(asQuestion);
    if (!unproved && waiting.length === MOST_IN_THREAD) {
      await p.mail.at(a, async (b, c) => {
        const look = new RecentLook(c, p.clock, allowance(b));
        look.hasNewest = true;
        await look.read(async () => {
          for await (const page of waitingIn(b, look, ref.threadId, history[0]?.id)) {
            const earlier = forReaders(page).map(asQuestion);
            incoming = earlier.concat(incoming);
            questions = earlier.concat(questions);
          }
        });
      });
    }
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
      incoming,
      unanswered: questions,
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
  async waiting(account: VoiceAccount, to: string[], thread?: ThreadRef): Promise<Waiting[]> {
    const a = rowOf(p, account.id);
    const own = ownOf(a);
    const people = new Set(
      to.map((h) => parseHandle('email', h)?.value ?? h).filter((h) => !own.includes(h)),
    );
    const skip = thread?.account === a.id ? thread['threadId'] : undefined;
    return p.mail.at(a, async (b, c) => {
      const look = new RecentLook(c, p.clock, allowance(b));
      const now = p.clock.now();
      const found: Timed[] = [];
      const seen = new Map<string, Timed[]>();
      await look.read(async () => {
        // When only the owner's send has come between two looks, it settles just that thread.
        const after = new Date(look.since).toISOString().slice(0, 'YYYY-MM-DD'.length);
        const [latest, previous] = await b.search(look, { after }, 2);
        const stamp = latest?.id ?? '';
        for (const from of people) {
          const key = JSON.stringify([a.id, a.binding, a.generation, from, skip]);
          const hit =
            kept.get(key, stamp, now) ??
            (latest?.sent && !latest.draft && !latest.away
              ? kept.change(key, previous?.id ?? '', stamp, now, (all) =>
                  all.filter((m) => m.message.thread['threadId'] !== latest.threadId),
                )
              : undefined);
          if (hit !== undefined) {
            found.push(...hit);
            continue;
          }
          look.hasNewest = false;
          const first = found.length;
          const used = new Set<string>();
          try {
            for await (const h of b.fromHeads(look, from, look.since)) {
              if (
                h.date < look.since ||
                h.sent ||
                h.draft ||
                h.away ||
                h.from?.handle.value !== from ||
                h.threadId === skip ||
                used.has(h.threadId)
              )
                continue;
              used.add(h.threadId);
              // Read a shared conversation once, keeping each writer's own words.
              const earlier = seen.get(h.threadId);
              if (earlier !== undefined) {
                found.push(...earlier.filter((m) => m.message.from === from));
                look.hasNewest = true;
                continue;
              }
              const messages: Timed[] = [];
              seen.set(h.threadId, messages);
              for await (const page of waitingIn(b, look, h.threadId)) {
                for (const w of page) {
                  const writer = w.from?.handle.value;
                  if (w.draft || w.away || writer === undefined || !people.has(writer)) continue;
                  const m: Timed = {
                    at: w.date,
                    message: {
                      text: p.mail.message(a, w).text,
                      thread: { channel: 'mail', account: a.id, threadId: w.threadId, messageId: w.id },
                      from: writer,
                    },
                  };
                  messages.push(m);
                  if (writer === from) found.push(m);
                }
                look.hasNewest = true;
              }
            }
            look.hasNewest = true;
          } finally {
            if (look.hasNewest && c.signal?.aborted !== true) kept.put(key, stamp, now, found.slice(first));
          }
        }
      });
      return found.sort((x, y) => x.at - y.at).map((m) => m.message);
    });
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

/** Read back to the owner's last reply. Only the masked words survive each page. */
async function* waitingIn(
  b: MailBackend,
  c: Credentials,
  id: string,
  before?: string,
): AsyncGenerator<Whole[]> {
  const seen = new Set<string>();
  const size = 12;
  for (;;) {
    const page = await b.thread(c, id, size, before);
    const waiting = unanswered(page, (w) => w.sent);
    yield waiting;
    const first = waiting[0];
    if (first === undefined || waiting.length < size) return;
    if (seen.has(first.id)) throw new XinuError('provider_error', 'The same page of mail came back twice.');
    seen.add(first.id);
    before = first.id;
  }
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
export const mailTargets = (
  p: VoiceParts,
): Required<Omit<TargetBuilder, 'nameOf' | 'known' | 'resolved'>> => ({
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
