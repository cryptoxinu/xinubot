import { createHash } from 'node:crypto';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import { findRow, rootOf } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Trigger } from '../../scheduler/automation.ts';
import type { StillTrue } from '../../scheduler/registries.ts';
import type { FoundFiring, Look, TriggerSource, Watch } from '../../scheduler/triggers/port.ts';
import type { Store } from '../../store/index.ts';
import { confirmedAudience, isKnown, sourceRef } from '../shared/handles.ts';
import { type MessageFacts, type NewItem, eventOf, filterOf, matches } from '../shared/message-source.ts';
import { noteGap } from './gaps.ts';
import { type MailConnector, notedFrom, ownOf, reasonIn } from './index.ts';
import { activationOf } from './switches.ts';
import type { Changes, MailBackend, Whole } from './types.ts';
import { readAddress } from './whose.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How far back a mailbox is read whose position is lost (rule 10). */
export const MOST_BACK_MS = 7 * 24 * HOUR;
/** Providers write the time of a mail a little before it can be found. */
const SLACK_MS = 10 * MINUTE;
/** What was found so lately may be in the next list as well, when the position is lost. */
const SEEN_MS = HOUR;
const MOST_FOUND = 2000;
/** So many mails are read in one look. */
const AT_ONCE = 20;
/** Several automations that wait for the same mailbox ask it once. */
const SHARED_MS = 30_000;

type ByMessage = Trigger & { kind: 'message' };
/** Where one watch has come to. It goes back and forth as JSON, and holds no word of a mail. */
interface State {
  /** In the words of the provider. */
  position: string;
  /** When the last look that came to its end began. */
  at: number;
  /** When the first one began. What is older was there already or came while it was off, and never is news. */
  began: number;
  /** Whose sign-in it was. The place in the mailbox of somebody else says nothing of this one. */
  binding: number;
  /** Under which switching on by the owner. What came between two of them came while it was off, and is no news (R-627). */
  activation: string;
  /** Short names of the mails that were looked at lately, and when. */
  seen: [name: string, at: number][];
}
interface News {
  /** The oldest first, as they came. */
  ids: string[];
  position: string;
  /**
   * The position was lost, and the mailbox was read again from this moment on. A provider can round it to the whole second or
   * day, so what is older is dropped here as well.
   */
  since: number | null;
  /** What lies too far back to be read. */
  gap: { from: number; to: number } | null;
}
type Shared<T> = Map<string, { until: number; work: Promise<T> }>;
export interface MailSourceParts {
  clock: Clock;
  store: () => Store;
  mail: MailConnector;
}

/** The row of mail behind the account that a trigger names, which may be the whole connection that it is a part of. */
export function mailBehind(r: Reader, id: string): Account | null {
  const a = findRow(r, id);
  if (a === null || a.kind === 'mail') return a;
  const part = r
    .prepare(
      `SELECT id FROM accounts WHERE kind = 'mail' AND state <> 'removing'
         AND json_extract(config, '$.connection.suite') = ?`,
    )
    .get([id]);
  return part === undefined ? null : findRow(r, String(part['id']));
}
/** Under which switching on by the owner new mail starts work here now, as a short name. Null: it starts none. */
function activationIn(r: Reader, { trigger }: Watch<ByMessage>): string | null {
  const a = mailBehind(r, trigger.account);
  const id = a === null ? null : activationOf(r, a.id, 'starts_work');
  return id === null ? null : short(id);
}
const works = (a: Account): boolean => a.state === 'ok' && !a.paused;

/** New mail as something that starts work: looked for once a minute while an automation waits for it (rules 9 and 32). */
export class MailSource implements TriggerSource<ByMessage> {
  readonly #p: MailSourceParts;
  readonly #changes: Shared<Changes> = new Map();
  readonly #news: Shared<News> = new Map();
  readonly #wholes: Shared<Whole | null> = new Map();

  constructor(p: MailSourceParts) {
    this.#p = p;
  }

  everyMinutes(): number {
    return 1;
  }
  check(r: Reader, { trigger, space }: Watch<ByMessage>): void {
    const a = mailBehind(r, trigger.account);
    if (a === null || a.space !== space)
      throw new XinuError('invalid_argument', 'this connection has no mail', { field: 'trigger.account' });
    filterOf(trigger.filter, 'trigger.filter');
  }
  mustBeAllowed(r: Reader, w: Watch<ByMessage>): void {
    if (activationIn(r, w) === null)
      throw new XinuError(
        ...(['policy_blocked', 'new mail starts no work until you switch that on for this account'] as const),
        { field: 'trigger.account' },
      );
  }

  waits(r: Reader, w: Watch<ByMessage>): string | null {
    // Of an account that is gone the owner hears by its hold.
    return mailBehind(r, w.trigger.account) === null || activationIn(r, w) !== null
      ? null
      : 'Waits: new mail may not start work in this account';
  }

  async poll(w: Watch<ByMessage>, given: Json | null): Promise<Look> {
    // While it is off nothing is asked, and the place is forgotten: what comes meanwhile is no news once it is on again.
    // The place belongs to one switching on, as it can go off and on again between two looks.
    if (!this.#isOn(w)) return { firings: [], state: null };
    await this.#knowsWhose(w);
    const activation = this.#p.store().readTx((r) => activationIn(r, w));
    if (activation === null) return { firings: [], state: null };
    const { a, binding } = this.#p.store().readTx((r) => {
      const found = mailBehind(r, w.trigger.account);
      if (found === null) throw new XinuError('not_found', 'there is no such mail account');
      // The connection works and mail alone does not: its card tells the owner, and that is no failure of the source.
      if (!works(found)) throw unreachable();
      return { a: found, binding: rootOf(r, found).binding };
    });
    const known = given as State | null;
    const at = this.#p.clock.now();
    try {
      // The first look tells of nothing: what is there is no news (rule 10).
      if (known?.binding !== binding || known.activation !== activation) {
        const position = await this.#p.mail.at(a, (b, c) => b.position(c), { binding });
        return { firings: [], state: stateOf({ position, at, began: at, binding, activation, seen: [] }) };
      }
      return await this.#look(w, a, known, at);
    } catch (e) {
      throw reasonIn(e) === 'server_unreachable' ? unreachable() : e;
    }
  }
  #isOn(w: Watch<ByMessage>): boolean {
    return this.#p.store().readTx((r) => activationIn(r, w)) !== null;
  }
  /**
   * After another sign-in the service has to say first whose mailbox it is, as the owner has switched it on for one address.
   * With another one it is off from here on.
   */
  async #knowsWhose({ trigger }: Watch<ByMessage>): Promise<void> {
    const unread = (): Account | null =>
      this.#p.store().readTx((r) => {
        const a = mailBehind(r, trigger.account);
        return a === null || !works(a) || notedFrom(r, a) !== null ? null : a;
      });
    const a = unread();
    if (a === null) return;
    try {
      await readAddress(this.#p, a);
    } catch (e) {
      throw reasonIn(e) === 'server_unreachable' ? unreachable() : e;
    }
    // Its place stays, and it is looked at a little later.
    if (unread() !== null) throw unreachable();
  }
  async #look(w: Watch<ByMessage>, a: Account, known: State, at: number): Promise<Look> {
    const { binding, activation } = known;
    const news = await this.#newsOf(a, known, at);
    const seen = new Set(known.seen.map(([name]) => name));
    const fresh = [...new Set(news.ids)].filter((id) => !seen.has(short(id)));
    const ids = fresh.slice(0, AT_ONCE);
    const wholes: Whole[] = [];
    for (const id of ids) {
      const whole = await this.#wholeOf(a, binding, id);
      if (whole !== null) wholes.push(whole);
    }
    const filter = filterOf(w.trigger.filter, 'trigger.filter');
    // What came before it was switched on is no news, also when it is moved now: a server then gives it a new number, and its
    // old time. Some keep whole seconds alone, so the second in which it began counts whole.
    const began = Math.floor(known.began / 1000) * 1000;
    const from = Math.max(known.at - SEEN_MS, news.since ?? 0, began);
    const firings = this.#p.store().readTx((r) => {
      // It was switched off while the service was asked, and maybe on again.
      if (activationIn(r, w) !== activation) return null;
      return (
        wholes
          // What the account sent itself is no news for its owner, nor is what lies in the bin by now.
          .filter((m) => !m.sent && !m.draft && !m.away)
          // Moved here by the owner, or put back by an Undo: a server may give it a new id, and it is no new mail. Its line,
          // its time and its size have to be the same together, as a sender chooses the first of them (rule 10).
          .filter((m) => m.sameAs === undefined || !seen.has(short(m.sameAs)))
          .filter((m) => m.date >= from)
          .map((m) => ({ item: this.#itemOf(r, a, activation, m), isOwn: isFromSelf(a, m) }))
          .filter(({ item, isOwn }) => matches(filter, item.facts, isOwn))
          .map(({ item }) => firingOf(a, item))
      );
    });
    if (firings === null) return { firings: [], state: null };
    const looked = [...ids, ...wholes.flatMap((m) => m.sameAs ?? [])].map((id): [string, number] => [
      short(id),
      at,
    ]);
    const all = [...known.seen, ...looked];
    // The place moves with the last of them, so that a crash in between finds the rest again.
    if (fresh.length > ids.length) return { firings, state: stateOf({ ...known, seen: all }), more: true };
    if (news.gap !== null) noteGap(this.#p, a, news.gap);
    const lately = all.filter(([, when]) => when > at - SEEN_MS);
    return { firings, state: stateOf({ ...known, position: news.position, at, seen: lately }) };
  }

  async #newsOf(a: Account, known: State, now: number): Promise<News> {
    const { binding, position, at, began } = known;
    const of = [a.id, binding, position];
    const changes = await this.#shared(this.#changes, of, () =>
      this.#p.mail.at(a, (b, c) => b.changes(c, position), { binding }),
    );
    if (!changes.lost) return { ids: changes.ids, position: changes.position, since: null, gap: null };
    // How far back it goes hangs on when this very watch has looked last, and on when it began.
    return this.#shared(this.#news, [...of, at, began], () =>
      this.#p.mail.at(a, (b, c) => anew(b, c, known, now), { binding }),
    );
  }
  /** Null for one that was deleted since it was found. */
  #wholeOf(a: Account, binding: number, id: string): Promise<Whole | null> {
    return this.#shared(this.#wholes, [a.id, binding, id], () =>
      this.#p.mail.at(a, (b, c) => orGone(b.message(c, id)), { binding }),
    );
  }
  /** For a moment, in memory alone. What failed is asked again. */
  #shared<T>(all: Shared<T>, of: readonly (string | number)[], ask: () => Promise<T>): Promise<T> {
    const [key, now] = [JSON.stringify(of), this.#p.clock.elapsed()];
    for (const [k, x] of all) if (x.until <= now) all.delete(k);
    const there = all.get(key);
    if (there !== undefined) return there.work;
    const made = { until: now + SHARED_MS, work: ask() };
    all.set(key, made);
    made.work.catch(() => {
      if (all.get(key) === made) all.delete(key);
    });
    return made.work;
  }

  /**
   * What was found before the owner switched it off starts nothing either, also when it is on again. What it has begun by
   * then comes to its end.
   */
  recheck(r: Reader, w: Watch<ByMessage>, keys: readonly string[], when: 'start' | 'delivery'): StillTrue {
    if (when === 'delivery') return { keys: [...keys] };
    const [a, activation] = [mailBehind(r, w.trigger.account), activationIn(r, w)];
    if (a === null || activation === null) return { keys: [] };
    return { keys: keys.filter((k) => k.startsWith(keyOf(a.id, activation, ''))) };
  }
  /** Right before the work: whoever has deleted a mail, or put it in the bin, wants nothing done about it (rule 39). */
  async confirm(w: Watch<ByMessage>, keys: readonly string[]): Promise<StillTrue> {
    const a = this.#p.store().readTx((r) => mailBehind(r, w.trigger.account));
    if (a === null) return { keys: [] };
    const still: string[] = [];
    for (const key of keys) {
      const id = idIn(a.id, key);
      const m = id === null ? null : await this.#p.mail.at(a, (b, c) => orGone(b.message(c, id)));
      if (m !== null && !m.away) still.push(key);
    }
    return { keys: still };
  }

  #itemOf(r: Reader, a: Account, activation: string, w: Whole): NewItem {
    const own = ownOf(a);
    const m = this.#p.mail.message(a, w);
    const from = w.from?.handle ?? null;
    const isProved = w.authenticated === 'pass';
    const audience = from === null || !isProved ? null : confirmedAudience(r, a.space, from.value);
    const facts: MessageFacts = {
      ...{ from, to: [...w.to, ...w.cc].map((p) => p.handle), subject: m.subject, text: m.text },
      ...{ labels: w.labels, hasAttachment: w.attachments.length > 0 },
      knownSender: from !== null && isKnown(r, a.space, from.value),
      direct: !w.automatic && w.to.some((p) => own.includes(p.handle.value)),
      ...{ mentionsOwner: false, authenticated: isProved },
      ...(audience === null ? {} : { audience }),
    };
    return {
      ...{ accountId: a.id, itemId: w.id, dedupeKey: keyOf(a.id, activation, w.id) },
      ...{ at: w.date, conversation: w.threadId, facts },
    };
  }
}

/** For a position that the provider does not know any more. */
async function anew(b: MailBackend, c: Credentials, known: State, now: number): Promise<News> {
  // The new position first: what comes while the list is read is in both, and is dropped as known the second time.
  const position = await b.position(c);
  const wanted = Math.max(known.at - SLACK_MS, known.began);
  const since = Math.max(wanted, now - MOST_BACK_MS);
  const { ids, all } = await b.inboxSince(c, since, MOST_FOUND);
  const gap = wanted < since ? { from: known.at, to: since } : all ? null : { from: known.at, to: now };
  return { ids: ids.toReversed(), position, since, gap };
}
async function orGone(work: Promise<Whole>): Promise<Whole | null> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return null;
    throw e;
  }
}

/**
 * Made of the id of the provider, as a sender chooses the `Message-ID` (rule 10), and of the switching on under which it was
 * found.
 */
const keyOf = (account: string, activation: string, id: string): string =>
  `mail:${account}:${activation}:${id}`;
/** The id of the provider in such a key. */
const idIn = (account: string, key: string): string | null => {
  const [kind, of, , ...id] = key.split(':');
  return kind === 'mail' && of === account && id.length > 0 ? id.join(':') : null;
};
/** A short name for an id that can be long. It names nothing outside of one account. */
const short = (id: string): string => createHash('sha256').update(id).digest('base64url').slice(0, 16);
const stateOf = (s: State): Json => ({ ...s });
/** The Watcher counts no failure for it and asks again a little later. */
const unreachable = (): XinuError =>
  new XinuError('tool_failed', 'the mail cannot be reached now', { reason: 'offline' });
/** Also one that only says so: nobody is told of a mail as news that has their own address on it. */
const isFromSelf = (a: Account, m: Whole): boolean =>
  m.from !== null && ownOf(a).includes(m.from.handle.value);

function firingOf(a: Account, item: NewItem): FoundFiring {
  const labels: Labels = {
    ...{ spaces: [a.space], private: true, untrusted: true },
    privateSources: [sourceRef(a.id, item.conversation)],
  };
  return { key: item.dedupeKey, event: eventOf('mail', item) as unknown as JsonObject, labels };
}
