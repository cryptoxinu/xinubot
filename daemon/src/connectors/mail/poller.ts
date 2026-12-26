import { putNotice } from '../../engine/health.ts';
import { type Reader, isPaused } from '../../engine/rows.ts';
import { findRow, rootOf } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { MessageFacts, NewItem } from '../shared/message-source.ts';
import { type MailConnector, WasStopped, configOf, ownOf, reasonIn } from './index.ts';
import {
  type Position,
  forgetSeen,
  positionOf,
  positions,
  putPosition,
  putSeen,
  unseen,
} from './positions.ts';
import type { MailBackend, Whole } from './types.ts';

/**
 * Whoever wants to hear of new mail. Nobody does in L20a, so no mailbox is asked for news: the trigger of L20b registers
 * the first one (rule 32). Both functions run in the transaction that moves the position, so that a crash can neither
 * lose a mail nor hand it on twice.
 */
export interface MailWatcher {
  /** The accounts that something which is switched on needs. */
  needs(r: Reader): readonly string[];
  found(t: Tx, items: readonly NewItem[]): void;
  /** Mail of this time was not looked at. */
  gap?(t: Tx, accountId: string, from: number, to: number): void;
}

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;
/** How far back a mailbox is read whose position is lost (rule 10). */
export const MOST_BACK_MS = 7 * 24 * HOUR;
/** Providers write the time of a mail a little before it can be found. */
const SLACK_MS = 10 * 60 * SECOND;
const MOST_FOUND = 2000;
/** So many mails are read and handed on in one go. */
const AT_ONCE = 20;

interface News {
  ids: string[];
  position: string;
  /** The position was lost, and with it the ids of what was handed on may be others now. */
  isAnew: boolean;
  /** What lies too far back to be read. */
  gap: { from: number; to: number } | null;
}
export interface PollerParts {
  clock: Clock;
  store: () => Store;
  mail: MailConnector;
  log: () => Logger;
  /** Whether this space knows an address from somewhere else than a mail. */
  knows: (r: Reader, space: string, handle: string) => boolean;
}

/** Looks for new mail, once a minute and account, and only while somebody waits for it (rule 9). No model is asked. */
export class Poller {
  readonly #p: PollerParts;
  readonly #watchers: MailWatcher[] = [];
  readonly #running = new Map<string, Promise<void>>();
  /** When each account was looked at last. */
  readonly #looked = new Map<string, number>();
  #timer: { cancel(): void } | null = null;

  constructor(p: PollerParts) {
    this.#p = p;
  }

  /** In `wire`, through `Host.extend`. */
  watch(w: MailWatcher): void {
    this.#watchers.push(w);
  }
  #needed(r: Reader): Set<string> {
    return new Set(this.#watchers.flatMap((w) => w.needs(r)));
  }

  start(): void {
    // With nobody waiting there is no timer either, so an idle Mac does nothing here.
    if (this.#watchers.length > 0 && this.#timer === null) this.#next(0);
  }
  async stop(): Promise<void> {
    this.#timer?.cancel();
    this.#timer = null;
    await Promise.all(this.#running.values());
  }
  #next(ms: number): void {
    this.#timer = this.#p.clock.setTimer(ms, () => {
      this.#next(SECOND * 10);
      this.#tick();
    });
  }
  #tick(): void {
    const { clock, store, log } = this.#p;
    store().tx((t) => this.#letGo(t));
    const due = store().readTx((r) =>
      isPaused(r)
        ? []
        : [...this.#needed(r)].filter((id) => {
            const a = findRow(r, id);
            const every = (a === null ? 60 : configOf(a).pollSeconds) * SECOND;
            return clock.elapsed() - (this.#looked.get(id) ?? -Infinity) >= every;
          }),
    );
    for (const id of due) this.look(id).catch((e: unknown) => log().error('mail.poll', e, { account: id }));
  }

  /** What comes while nobody waits is no news for whoever waits next, who begins at the time of their own. */
  #letGo(t: Tx): void {
    const needed = this.#needed(t);
    for (const [id, p] of positions(t))
      if (p.watched && !needed.has(id)) putPosition(t, id, { ...p, watched: false }, this.#p.clock.now());
  }

  /** One look at one mailbox. Whoever asks meanwhile gets the same one. */
  look(id: string): Promise<void> {
    const there = this.#running.get(id);
    if (there !== undefined) return there;
    this.#looked.set(id, this.#p.clock.elapsed());
    const run = this.#look(id)
      .catch((e: unknown) => {
        // A pause, and what the owner has a card for already, are no faults of this look. The position stays.
        if (e instanceof WasStopped || reasonIn(e) !== null || isQuiet(e)) return;
        throw e;
      })
      .finally(() => this.#running.delete(id));
    this.#running.set(id, run);
    return run;
  }

  async #look(id: string): Promise<void> {
    const { clock, store, mail } = this.#p;
    const now = store().readTx((r) => {
      const a = findRow(r, id);
      if (a === null) return null;
      const root = rootOf(r, a);
      const works = (x: Account): boolean => x.state === 'ok' && !x.paused;
      if (!works(a) || !works(root)) return null;
      return { a, binding: root.binding, known: positionOf(r, id), watched: this.#needed(r).has(id) };
    });
    if (now === null) return;
    const { a, binding, known, watched } = now;
    const at = clock.now();
    const under = { binding };
    const isNew = known?.binding !== binding;
    if (!isNew && !watched) return;
    if (isNew || !known.watched) {
      // The first look, and the first one that anybody waits for, tells of nothing: what is there is no news (rule 10).
      const position = await mail.at(a, (b, c) => b.position(c), under);
      this.#write(a, binding, (t) => {
        if (isNew) forgetSeen(t, id);
        putPosition(t, id, { position, at, binding, watched }, at);
      });
      return;
    }
    const news = await mail.at(a, (b, c) => this.#newsOf(b, c, known, at), under);
    const fresh = store().readTx((r) => unseen(r, id, news.ids));
    for (let n = 0; n < fresh.length; n += AT_ONCE) {
      const ids = fresh.slice(n, n + AT_ONCE);
      const wholes = await mail.at(a, (b, c) => read(b, c, ids), under);
      this.#write(a, binding, (t) => {
        const items = wholes
          // Known by its id, its time and its size together, and only here (rule 10).
          .filter((w) => !news.isAnew || w.sameAs === undefined || unseen(t, id, [w.sameAs]).length > 0)
          // What the account sent itself is no news for its owner, nor is what lies in the bin by now.
          .filter((w) => !w.sent && !w.draft && !w.away)
          .map((w) => this.#itemOf(t, a, w));
        if (items.length > 0) for (const w of this.#watchers) w.found(t, items);
        putSeen(t, id, [...ids, ...wholes.flatMap((w) => w.sameAs ?? [])], at);
      });
    }
    this.#write(a, binding, (t) => {
      putPosition(t, id, { position: news.position, at, binding, watched }, at);
      if (news.gap === null) return;
      const { from, to } = news.gap;
      for (const w of this.#watchers) w.gap?.(t, id, from, to);
      putNotice(t, { code: 'mail_gap', text: gapText(a.label, from, to), labels: labelsOf(a) });
    });
  }
  async #newsOf(b: MailBackend, c: Credentials, known: Position, now: number): Promise<News> {
    const changes = await b.changes(c, known.position);
    if (!changes.lost) return { ids: changes.ids, position: changes.position, isAnew: false, gap: null };
    // The new position first: what comes while the list is read is in both, and is dropped as known the second time.
    const position = await b.position(c);
    const wanted = known.at - SLACK_MS;
    const since = Math.max(wanted, now - MOST_BACK_MS);
    const { ids, all } = await b.inboxSince(c, since, MOST_FOUND);
    // The oldest first, as they came.
    const gap = wanted < since ? { from: known.at, to: since } : all ? null : { from: known.at, to: now };
    return { ids: ids.toReversed(), position, isAnew: true, gap };
  }

  /** Nothing is written for an account that was paused, taken away or signed in by somebody else meanwhile. */
  #write(a: Account, binding: number, fn: (t: Tx) => void): void {
    this.#p.store().tx((t) => {
      const now = findRow(t, a.id);
      if (now === null) throw new WasStopped();
      const root = rootOf(t, now);
      const stands = [now, root].every((x) => !x.paused && x.state !== 'removing');
      if (!stands || root.binding !== binding || now.generation !== a.generation) throw new WasStopped();
      fn(t);
    });
  }

  #itemOf(r: Reader, a: Account, w: Whole): NewItem {
    const own = ownOf(a);
    const m = this.#p.mail.message(a, w);
    const to = [...w.to, ...w.cc].map((p) => p.handle);
    const from = w.from?.handle ?? null;
    const facts: MessageFacts = {
      ...{ from, to, subject: m.subject, text: m.text, labels: w.labels },
      hasAttachment: w.attachments.length > 0,
      knownSender: from !== null && this.#p.knows(r, a.space, from.value),
      direct: !w.automatic && w.to.some((p) => own.includes(p.handle.value)),
      ...{ mentionsOwner: false, authenticated: w.authenticated === 'pass' },
    };
    return {
      ...{ accountId: a.id, itemId: w.id, dedupeKey: `mail:${a.id}:${w.id}` },
      ...{ at: w.date, conversation: w.threadId, facts },
    };
  }
}

/** Those that are still there, one after the other. */
async function read(b: MailBackend, c: Credentials, ids: readonly string[]): Promise<Whole[]> {
  const out: Whole[] = [];
  for (const id of ids)
    try {
      out.push(await b.message(c, id));
    } catch (e) {
      if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
    }
  return out;
}
/** Said by Connections when the account cannot be used now, and by a provider that is busy. The next look tries again. */
const isQuiet = (e: unknown): boolean =>
  e instanceof XinuError &&
  (['paused', 'superseded', 'not_found', 'needs_sign_in', 'provider_error', 'timeout'] as string[]).includes(
    e.code,
  );
const timeText = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const gapText = (label: string, from: number, to: number): string =>
  `New mail of ${label} was not looked at from ${timeText(from)} to ${timeText(to)}. It is in your mailbox as always.`;
const labelsOf = (a: Account) => ({
  ...{ spaces: [a.space], private: true, untrusted: false, privateSources: [a.id] },
});
