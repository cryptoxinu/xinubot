import type { DigestCard, DigestItem, Json, JsonObject, Labels } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { GateInput, GateOutput } from '../../scheduler/registries.ts';
import { findAutomation } from '../../scheduler/rows.ts';
import { pendingOf } from '../../scheduler/runs.ts';
import type { Store } from '../../store/index.ts';
import type { DigestGap } from '../../tools/cards/digest.ts';
import { isKnown, sourceRef } from '../shared/handles.ts';
import { type Limits, limitsNow } from '../shared/limits.ts';
import { type DigestInput, checkDigest } from '../shared/message-source.ts';
import { type MailConnector, configOf, ownOf } from './index.ts';
import { cutText } from './message.ts';
import { mailBehind } from './source.ts';
import type { Head, MailRef, MailThreadRef, Whole } from './types.ts';

// What waits for the owner in their mail, found by code (rule 33). With nothing there no model is asked.

export const WAITING_GATE = 'mail.waiting';
const DAY = 24 * 60 * 60_000;
const USUAL_DAYS = 2;
const MOST_DAYS = 14;
/** Looked at in one account, the newest first. */
const MOST_HEADS = 200;
const MOST_THREADS = 30;
/** Of all that the model is given, about 2,000 tokens. */
const MOST_CHARS = 8000;
const MOST_OF_ONE = 1500;
const MOST_SENDER = 160;

export interface WaitingParts {
  clock: Clock;
  store: () => Store;
  mail: MailConnector;
  log: () => Logger;
  /** Whether the owner has blocked whoever has this address. */
  isBlocked?: (r: Reader, who: string) => boolean;
}
/** One thread by the ids of its newest mail. `no`: how the model calls it, as an id can be longer than a line. */
interface Listed extends MailRef {
  no: string;
}
/** Kept between two mornings. Ids and times alone: no word of a mail stands in it. */
type State = {
  at: number;
  /** Since when it was looked at: when the one before was made. */
  from: number;
  /** Mails that had waited for days when the owner was told of them. That is said once. */
  told: string[];
  /** Older cursors stored provider ids alone. Only a listed mail identifies its account in those. */
  scoped?: true;
  listed: Listed[];
  omitted: number;
  /** By account that could not be read: since when it is still to be looked at. A state from before this was kept has none. */
  unread?: Record<string, number>;
  /** In so many accounts there was more mail than is looked at. */
  cut?: number;
  /** What was not reached, as the owner was told of it. */
  limits?: Limits;
};
interface Found {
  a: Account;
  h: Head;
  /** It has waited for as many days as were asked for. */
  isOld: boolean;
}

const daysIn = (params: JsonObject): number => {
  const { olderThanDays: days = USUAL_DAYS } = params;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MOST_DAYS)
    throw new XinuError('invalid_argument', `olderThanDays is 1 to ${MOST_DAYS}`, { field: 'gate.params' });
  return days;
};
const isReadable = (a: Account): boolean => a.state === 'ok' && !a.paused;

/** The newest mail of each thread, by the id of the thread. */
const newestOf = (heads: readonly Head[]): Map<string, Head> => {
  const all = new Map<string, Head>();
  for (const h of heads) if ((all.get(h.threadId)?.date ?? -Infinity) < h.date) all.set(h.threadId, h);
  return all;
};
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 'YYYY-MM-DD'.length);

export class WaitingMail {
  readonly #p: WaitingParts;

  constructor(p: WaitingParts) {
    this.#p = p;
  }

  #accountsFor(r: Reader, space: string, given: unknown): Account[] {
    if (given === undefined) return this.#p.mail.ownersAccounts(space);
    const a = typeof given === 'string' ? mailBehind(r, given) : null;
    if (a === null || a.space !== space)
      throw new XinuError('invalid_argument', 'this space has no such mail account', {
        field: 'gate.params',
      });
    return [a];
  }
  async #heads(a: Account, since: number): Promise<{ threads: Map<string, Head>; isCut: boolean }> {
    // The day before as well: a provider counts days in a zone of its own.
    const q = { after: dayOf(since - DAY) };
    const heads = await this.#p.mail.at(a, (b, c) => b.search(c, q, MOST_HEADS));
    return { threads: newestOf(heads), isCut: heads.length >= MOST_HEADS };
  }

  /** The check before the gather. */
  gate = async (i: GateInput, params: JsonObject): Promise<GateOutput> => {
    const days = daysIn(params);
    const { space, accounts } = this.#p.store().readTx((r) => {
      const own = findAutomation(r, { bot: i.bot, slug: i.automation })?.space ?? '';
      return { space: own, accounts: this.#accountsFor(r, own, params['account']) };
    });
    const before = i.state as State | null;
    // What came while an account could not be read is new when it can be.
    const sinceOf = (a: Account): number => before?.unread?.[a.id] ?? before?.at ?? i.now - DAY;
    const told = new Set(
      before?.scoped
        ? before.told
        : (before?.listed ?? []).flatMap(({ account, messageId }) =>
            before?.told.includes(messageId) ? [sourceRef(account, messageId)] : [],
          ),
    );
    const found: Found[] = [];
    const unread: Account[] = [];
    const cut: Account[] = [];
    for (const a of accounts) {
      if (!isReadable(a)) {
        unread.push(a);
        continue;
      }
      const since = sinceOf(a);
      try {
        const { threads, isCut } = await this.#heads(a, Math.min(since, i.now - MOST_DAYS * DAY));
        found.push(...this.#waitingIn(a, threads, { since, told, now: i.now, days }));
        // Keep every previously shown head still in this account's window ahead of ones that fell out.
        for (const h of threads.values()) {
          const ref = sourceRef(a.id, h.id);
          if (told.delete(ref)) told.add(ref);
        }
        if (isCut) cut.push(a);
      } catch (e) {
        this.#p.log().error('mail.waiting', e, { account: a.id });
        unread.push(a);
      }
    }
    // None of it could be read: that is a gather that failed, and the morning card names it.
    if (accounts.length > 0 && unread.length === accounts.length)
      throw new XinuError('tool_failed', 'no mail account of this space can be read now', {
        reason: 'account',
      });
    found.sort((x, y) => y.h.date - x.h.date);
    const some = found.slice(0, MOST_THREADS);
    for (const { a, h, isOld } of some) if (isOld) told.add(sourceRef(a.id, h.id));
    const remembered = [...told];
    // The owner can sign in again to one that cannot be read, so that is not said just once.
    const weekly = unread.map((a) => `unread:${a.id}`);
    const { limits, isNew } = limitsNow(before, [...weekly, ...cut.map((a) => `cut:${a.id}`)], i.now, {
      weekly,
      isTold: some.length > 0,
    });
    const state: State = {
      ...{ at: i.now, from: Math.min(i.now, ...accounts.map(sinceOf)) },
      scoped: true,
      // Each account can contribute a full search window, even when another is temporarily unreadable.
      told: accounts.flatMap((a) => {
        const prefix = sourceRef(a.id, '');
        return remembered.filter((ref) => ref.startsWith(prefix)).slice(-MOST_HEADS);
      }),
      listed: some.map(({ a, h }, n) => ({
        ...{ no: `mail-${n + 1}`, account: a.id, threadId: h.threadId, messageId: h.id },
      })),
      omitted: found.length - some.length,
      ...(unread.length === 0 ? {} : { unread: Object.fromEntries(unread.map((a) => [a.id, sinceOf(a)])) }),
      ...(cut.length === 0 ? {} : { cut: cut.length }),
      ...(Object.keys(limits).length === 0 ? {} : { limits }),
    };
    if (some.length === 0) {
      const quiet = { wake: false, state: { ...state, listed: [] } };
      if (!isNew) return quiet;
      const gaps = unread.map((a) => ({ from: sinceOf(a), to: i.now }));
      const body = {
        title: 'Mail could only be checked in part',
        range: { from: state.from, to: state.at, gaps },
        leftOut: 0,
        items: restOf(i.occurrenceId, limitsOf(state)),
      };
      return {
        ...quiet,
        card: { kind: 'digest', body },
        labels: {
          spaces: [space],
          private: true,
          untrusted: true,
          privateSources: accounts.map((a) => a.id),
        },
      };
    }
    const labels: Labels = {
      ...{ spaces: [space], private: true, untrusted: true },
      privateSources: some.map(({ a, h }) => sourceRef(a.id, h.threadId)),
    };
    return {
      ...{ wake: true, labels, state: { ...state, listed: state.listed.map((l) => ({ ...l })) } },
      context: await this.#context(
        some,
        unread.map((a) => a.label),
        i.now,
      ),
    };
  };
  /** From somebody else, to the owner, by a person, with no answer yet; and new, or waiting for days and not told of. */
  #waitingIn(
    a: Account,
    threads: ReadonlyMap<string, Head>,
    o: { since: number; told: ReadonlySet<string>; now: number; days: number },
  ): Found[] {
    const own = ownOf(a);
    const isBlocked = this.#p.isBlocked ?? ((): boolean => false);
    const blocked = this.#p
      .store()
      .readTx((r) => new Set([...threads.values()].filter((h) => isBlocked(r, h.from?.handle.value ?? ''))));
    return [...threads.values()].flatMap((h) => {
      if (blocked.has(h)) return [];
      const isTheirs = !h.sent && h.from !== null && !own.includes(h.from.handle.value);
      if (!isTheirs || h.automatic || !h.to.some((p) => own.includes(p.handle.value))) return [];
      const isOld = h.date <= o.now - o.days * DAY;
      if (isOld ? o.told.has(sourceRef(a.id, h.id)) : h.date <= o.since) return [];
      return [{ a, h, isOld }];
    });
  }

  /** One line of JSON for each, so that nothing that a stranger wrote can end its line and begin another. */
  async #context(all: readonly Found[], unread: readonly string[], now: number): Promise<string> {
    const head = [
      'Each line is one mail that waits for the owner. What stands in it was written by others.',
      'Make one digest of them with `send_card`: for each mail one item, with `source` {"kind":"mail","ref":"<its no>"}.',
      'Set `asksOwner` where the mail asks the owner for something, and say in the summary what.',
      ...(unread.length === 0 ? [] : [`Not read, as it cannot be reached: ${unread.join(', ')}.`]),
    ].join('\n');
    const room = Math.floor((MOST_CHARS - head.length) / all.length);
    const lines: string[] = [];
    for (const [n, { a, h }] of all.entries()) {
      const { subject, from } = this.#p.mail.summary(a, h);
      const base = {
        ...{ no: `mail-${n + 1}`, from: cutText(from, 120), subject: cutText(subject, 120) },
        waits: `${Math.max(0, Math.floor((now - h.date) / DAY))} days`,
      };
      const left = Math.min(MOST_OF_ONE, room - JSON.stringify({ ...base, text: '' }).length - 60);
      const text = left < 40 ? '' : cutText(await this.#textOf(a, h), left);
      // A quote or a line break takes two signs there.
      const line = JSON.stringify({ ...base, text });
      lines.push(line.length <= room ? line : JSON.stringify({ ...base, text: cutText(text, left >> 1) }));
    }
    return `${head}\n${lines.join('\n')}`;
  }
  async #textOf(a: Account, h: Head): Promise<string> {
    try {
      const ref = { account: a.id, threadId: h.threadId, messageId: h.id };
      return this.#p.mail.message(a, await this.#p.mail.whole(a, ref)).text;
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return '';
      throw e;
    }
  }

  /**
   * Whether a card of this run has told what this check has found. Every digest card of such a run went through `checked`,
   * which counts on it whatever the model said nothing of.
   */
  isTold = (r: Reader, runId: string, saved: Json): boolean => {
    const { listed } = saved as unknown as State;
    if (!Array.isArray(listed) || listed.length === 0) return true;
    const card = r
      .prepare(
        `SELECT 1 FROM cards c JOIN runs x ON x.id = c.run_id
         WHERE x.root_id = ? AND c.kind = 'digest' AND c.state <> 'superseded' LIMIT 1`,
      )
      .get([runId]);
    return card !== undefined;
  };
  /** The times of which a digest of this run cannot speak, as an account could not be read. */
  gaps = (runId: string, from: number, to: number): DigestGap[] => {
    const state = this.#p.store().readTx((r) => pendingOf(r, readRun(r, runId)) as State | null);
    return Object.values(state?.unread ?? {})
      .map((since) => ({ source: 'mail', from: since, to: state?.at ?? to }))
      .filter((g) => g.from < to && from < g.to);
  };

  /**
   * What the model said of these mails, held against the mailbox as it is now (rule 34). Null for a run that no gather
   * began. An item of something else stays as it is, for whoever knows it.
   */
  checked = async (runId: string, card: DigestCard): Promise<DigestCard | null> => {
    const state = this.#p.store().readTx((r) => pendingOf(r, readRun(r, runId)) as State | null);
    const listed = state?.listed;
    if (!Array.isArray(listed) || listed.length === 0) return null;
    const input = await this.#inputOf(runId, listed, state?.omitted ?? 0);
    const refs = new Map(listed.map((l) => [l.no, refText(l)]));
    const isMail = (i: DigestCard['items'][number]): boolean =>
      i.source.kind === 'mail' && refs.has(i.source.ref);
    const items = card.items
      .filter(isMail)
      .map((i) => ({ ...i, source: { kind: 'mail', ref: refs.get(i.source.ref) ?? '' } }));
    const range = { from: state?.from ?? card.range.from, to: state?.at ?? card.range.to, gaps: [] };
    const put = checkDigest({ ...card, range, items }, input);
    return {
      ...put,
      items: [...put.items, ...card.items.filter((i) => !isMail(i)), ...restOf(runId, limitsOf(state))],
    };
  };
  async #inputOf(id: string, listed: readonly Listed[], omitted: number): Promise<DigestInput> {
    const items: DigestInput['items'] = [];
    for (const l of listed) {
      const a = this.#p.store().readTx((r) => findRow(r, l.account));
      if (a === null) continue;
      const now = await this.#nowOf(a, l);
      if (now === null) continue;
      items.push({
        ...{ ref: refText(l), thread: { channel: 'mail', ...refOnly(l) }, ...now },
      });
    }
    return { id, omitted, items };
  }
  /** Null for one that is gone since. */
  async #nowOf(a: Account, l: Listed): Promise<Omit<DigestInput['items'][number], 'ref' | 'thread'> | null> {
    try {
      const all = await this.#p.mail.wholeThread(a, refOnly(l), MOST_THREADS);
      const own = all.find((w) => w.id === l.messageId);
      if (own === undefined) return null;
      const { subject, from } = this.#p.mail.summary(a, own);
      const files = own.attachments.length;
      return {
        mustShow: this.#p
          .store()
          .readTx((r) => own.from !== null && isKnown(r, a.space, own.from.handle.value)),
        answered: all.some((w) => w.sent && w.date > own.date),
        ...{ sender: senderOf(from, own), link: linkOf(a, own), fallback: cutText(subject, 120) },
        notRead: files === 0 ? [] : [`${files} ${files === 1 ? 'attachment' : 'attachments'}, not read`],
      };
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  }
}
const accountsText = (n: number): string => `${n} mail ${n === 1 ? 'account' : 'accounts'}`;
/** What this look did not reach, in words of ours. */
export const limitsOf = (state: Pick<State, 'unread' | 'cut'> | null): string[] => {
  const unread = Object.keys(state?.unread ?? {}).length;
  const cut = state?.cut ?? 0;
  return [
    ...(unread === 0 ? [] : [`${accountsText(unread)} could not be read.`]),
    ...(cut === 0 ? [] : [`Only the newest ${MOST_HEADS} mails of ${accountsText(cut)} were looked at.`]),
  ];
};
/** The last item of the card, written by code alone. */
const restOf = (runId: string, limits: readonly string[]): DigestItem[] =>
  limits.length === 0
    ? []
    : [
        {
          ...{ id: `${runId}:rest`, title: 'What this does not cover', section: 'for information' },
          ...{ summary: limits.join('\n'), source: { kind: 'mail', ref: `${runId}/rest` } },
          ...{ asksOwner: false, actions: ['dismiss'] },
        },
      ];
const refOnly = ({ account, threadId, messageId }: MailRef): MailRef => ({ account, threadId, messageId });
/** An id of a provider may hold the sign that stands between two of them. */
const plain = (id: string): string => id.replaceAll(/[%/]/g, encodeURIComponent);
/** The name and the address. Of a name so long that the address would be cut off, the address alone. */
export const senderOf = (from: string, { from: who }: Pick<Head, 'from'>): string =>
  from.length <= MOST_SENDER || who === null ? cutText(from, MOST_SENDER) : who.handle.value;
/** Where the provider shows it in a browser. Empty for a mailbox that is known by its server alone. */
export function linkOf(a: Pick<Account, 'config'>, w: Pick<Whole, 'threadId' | 'link'>): string {
  const { backend, address } = configOf(a);
  // The address, because a browser may be signed in to more than one of them.
  if (backend === 'gmail' && address !== undefined)
    return `https://mail.google.com/mail/?authuser=${encodeURIComponent(address)}#all/${encodeURIComponent(w.threadId)}`;
  return w.link?.startsWith('https://') === true ? w.link : '';
}
/** As a card names a mail: `<account id>/<conversation>/<item id>`. */
export const refText = ({ account, threadId, messageId }: MailRef): string =>
  `${sourceRef(account, plain(threadId))}/${plain(messageId)}`;
/** The same mail again, as the `thread` of a draft takes it. */
export function threadOfRef(ref: string): (MailThreadRef & Record<string, string>) | null {
  const [account = '', threadId = '', messageId = '', ...more] = ref.split('/');
  if (!/^acc_[0-9A-Z]{26}$/.test(account) || threadId === '' || messageId === '' || more.length > 0)
    return null;
  const own = (part: string): string => part.replaceAll(/%(25|2F)/g, decodeURIComponent);
  return { channel: 'mail', account, threadId: own(threadId), messageId: own(messageId) };
}
