import { createHash } from 'node:crypto';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import { mustBeSignIn, rootOf, signInOf } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Trigger } from '../../scheduler/automation.ts';
import type { StillTrue } from '../../scheduler/registries.ts';
import type { FoundFiring, Look, TriggerSource, Watch } from '../../scheduler/triggers/port.ts';
import type { Store } from '../../store/index.ts';
import { partBehind } from '../shared/account-work.ts';
import { confirmedAudience, isKnown, sourceRef } from '../shared/handles.ts';
import { type MessageFacts, type NewItem, eventOf, filterOf, matches } from '../shared/message-source.ts';
import { noteGap, noteInDoubt } from './gaps.ts';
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
/** So near to the moment from which mail counts, two clocks and a time in whole seconds do not say on which side it lies. */
const NEAR_MS = 5000;
/** What was found so lately may be in the next list as well, when the position is lost. */
const SEEN_MS = HOUR;
const MOST_FOUND = 2000;
/** So many mails are read in one look. */
const AT_ONCE = 20;
/** Several automations that wait for the same mailbox ask it once. */
const SHARED_MS = 30_000;

type ByMessage = Trigger & { kind: 'message' };
/** What a watch knows before its first look. It goes back and forth as JSON, and holds no word of a mail. */
interface Armed {
  /** When it was switched on. */
  armed: number;
  /** New mail may start no work here, so nobody waits for a look. */
  isOff?: true;
}
/** Where one watch has come to. */
interface State extends Armed {
  /** In the words of the provider. Null until the first look has come to its end. */
  position: string | null;
  /** When the last look that came to its end began. */
  at: number;
  /**
   * From when on a mail is news: since then it waits, and since then the owner lets new mail start work. What is older was
   * there already or came while it was off, and never is news.
   */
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
export const mailBehind = (r: Reader, id: string): Account | null => partBehind(r, id, 'mail');
/** Under which switching on by the owner new mail starts work here now, by a short name, and since when. Null: it starts none. */
function activationIn(r: Reader, { trigger }: Watch<ByMessage>): { name: string; since: number } | null {
  const a = mailBehind(r, trigger.account);
  const now = a === null ? null : activationOf(r, a.id, 'starts_work');
  return now === null ? null : { name: short(now.id), since: now.at };
}
/** Whose mail is read, under which sign-in, and by which switching on. */
interface Under {
  a: Account;
  binding: number;
  signIn: string;
  activation: string;
  /** When that was. */
  since: number;
}
/** What the time of a mail, and the way in which it was found, say of it. */
type Standing = 'news' | 'old' | 'in_doubt';
function standingOf(date: number, { began, position }: State): Standing {
  // Nothing but its time speaks for one that the first look finds: it can have been there before.
  if (position === null)
    return date >= began + NEAR_MS ? 'news' : date <= began - NEAR_MS ? 'old' : 'in_doubt';
  // It came after the place that was noted then. With an earlier time it is late or was moved here.
  return date >= began ? 'news' : date < began - SLACK_MS ? 'old' : 'in_doubt';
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
  /** From this moment on nothing is lost, however long the first look has to wait. */
  begin(): Json {
    return armedOf(this.#p.clock.now());
  }
  /** The first look is wanted at once. */
  nextAt(_: Watch<ByMessage>, state: Json): number | null {
    const known = state as unknown as Armed | State | null;
    return known === null || 'position' in known || known.isOff === true ? null : 0;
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
    const at = this.#p.clock.now();
    const known = given as unknown as Armed | State | null;
    const armed = known?.armed ?? at;
    // While it is off nothing is asked, and the place is forgotten: what comes meanwhile is no news once it is on again.
    // The place belongs to one switching on, as it can go off and on again between two looks.
    const off: Look = { firings: [], state: { ...armedOf(armed), isOff: true } };
    if (this.#p.store().readTx((r) => activationIn(r, w)) === null) return off;
    try {
      const now = await this.#whoseNow(w);
      return now === null ? off : await this.#look(w, now, placeIn(known, now, { armed, at }), at);
    } catch (e) {
      throw orUnreachable(e);
    }
  }
  /**
   * Whose mail it is and under which switching on, once the service has said so to the sign-in in force. Null: new mail
   * starts no work, as after another address. Throws while nobody can say it.
   */
  async #whoseNow(w: Watch<ByMessage>): Promise<Under | null> {
    await this.#knowsWhose(w);
    return this.#p.store().readTx((r) => {
      const activation = activationIn(r, w);
      if (activation === null) return null;
      const a = mailBehind(r, w.trigger.account);
      if (a === null) throw new XinuError('not_found', 'there is no such mail account');
      // The connection works and mail alone does not: its card tells the owner, and that is no failure of the source.
      if (!works(a) || notedFrom(r, a) === null) throw unreachable();
      return {
        a,
        binding: rootOf(r, a).binding,
        signIn: signInOf(r, a),
        activation: activation.name,
        since: activation.since,
      };
    });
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
    // Its place stays, and where it is not read by then it is looked at a little later.
    if (a !== null) await readAddress(this.#p, a);
  }
  async #look(w: Watch<ByMessage>, { a, signIn }: Under, known: State, at: number): Promise<Look> {
    const { activation } = known;
    const news = await this.#newsOf(a, signIn, known, at);
    const seen = new Set(known.seen.map(([name]) => name));
    const fresh = [...new Set(news.ids)].filter((id) => !seen.has(short(id)));
    const ids = fresh.slice(0, AT_ONCE);
    const wholes: Whole[] = [];
    for (const id of ids) {
      const whole = await this.#wholeOf(a, signIn, id);
      if (whole !== null) wholes.push(whole);
    }
    const filter = filterOf(w.trigger.filter, 'trigger.filter');
    const from = Math.max(known.at - SEEN_MS, news.since ?? 0);
    const found = this.#p.store().readTx((r) => {
      // Whose mail it is has to be asked anew after a sign-in in between.
      mustBeSignIn(r, a, signIn);
      // It was switched off while the service was asked, and maybe on again.
      if (activationIn(r, w)?.name !== activation) return null;
      return (
        wholes
          // What the account sent itself is no news for its owner, nor is what lies in the bin by now.
          .filter((m) => !m.sent && !m.draft && !m.away)
          // Moved here by the owner, or put back by an Undo: a server may give it a new id, and it is no new mail. Its line,
          // its time and its size have to be the same together, as a sender chooses the first of them (rule 10).
          .filter((m) => m.sameAs === undefined || !seen.has(short(m.sameAs)))
          // What came before it was switched on is no news, also when it is moved now: a server then gives it a new number,
          // and its old time.
          .filter((m) => m.date >= from && standingOf(m.date, known) !== 'old')
          .map((m) => ({ m, item: this.#itemOf(r, a, activation, m) }))
          .filter(({ m, item }) => matches(filter, item.facts, isFromSelf(a, m)))
      );
    });
    if (found === null) return { firings: [], state: armedOf(known.armed) };
    const { news: firing = [], in_doubt: doubtful = [] } = Object.groupBy(found, ({ m }) =>
      standingOf(m.date, known) === 'news' ? 'news' : 'in_doubt',
    );
    const firings = firing.map(({ item }) => firingOf(a, item));
    noteInDoubt(
      ...([this.#p, a] as const),
      doubtful.map(({ m }) => ({ name: short(m.sameAs ?? m.id), at: m.date })),
    );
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

  async #newsOf(a: Account, signIn: string, known: State, now: number): Promise<News> {
    const { position, at, began } = known;
    const of = [a.id, signIn, position];
    if (position !== null) {
      const changes = await this.#shared(this.#changes, of, () =>
        this.#p.mail.at(a, (b, c) => b.changes(c, position), { signIn }),
      );
      if (!changes.lost) return { ids: changes.ids, position: changes.position, since: null, gap: null };
    }
    // How far back it goes hangs on when this very watch has looked last, and on when it began. The first look is one like
    // that: whatever has come between the switching on and now is news, however long that was.
    return this.#shared(this.#news, [...of, at, began], () =>
      this.#p.mail.at(a, (b, c) => anew(b, c, known, now), { signIn }),
    );
  }
  /** Null for one that was deleted since it was found. */
  #wholeOf(a: Account, signIn: string, id: string): Promise<Whole | null> {
    return this.#shared(this.#wholes, [a.id, signIn, id], () =>
      this.#p.mail.at(a, (b, c) => orGone(b.message(c, id)), { signIn }),
    );
  }
  /** For a moment, in memory alone, and for one sign-in. What failed is asked again. */
  #shared<T>(all: Shared<T>, of: readonly (string | number | null)[], ask: () => Promise<T>): Promise<T> {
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
    // Somebody has signed in since the service was asked: whether it is still the address that was switched on, nobody knows.
    if (notedFrom(r, a) === null) return { keys: [], unknown: true };
    return { keys: keys.filter((k) => isOf(k, a.id, activation.name)) };
  }
  /** Right before the work: whoever has deleted a mail, or put it in the bin, wants nothing done about it (rule 39). */
  async confirm(w: Watch<ByMessage>, keys: readonly string[]): Promise<StillTrue> {
    const now = await this.#whoseNow(w);
    if (now === null) return { keys: [] };
    const { a, signIn, activation } = now;
    const still: string[] = [];
    const as: Record<string, JsonObject> = {};
    for (const key of keys) {
      const named = namedIn(key);
      if (named === null || !isOf(key, a.id, activation)) continue;
      const m = await this.#p.mail.at(a, (b, c) => whereNow(b, c, named), { signIn });
      if (m === null || m.away) continue;
      still.push(key);
      if (m.id !== named.id)
        as[key] = this.#p
          .store()
          .readTx((r) => eventOf('mail', this.#itemOf(r, a, activation, m)) as unknown as JsonObject);
    }
    return { keys: still, as };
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
      ...{ accountId: a.id, itemId: w.id, dedupeKey: keyOf(a.id, activation, w) },
      ...{ at: w.date, conversation: w.threadId, facts },
    };
  }
}

/** For a position that the provider does not know any more. */
async function anew(b: MailBackend, c: Credentials, known: State, now: number): Promise<News> {
  // The new position first: what comes while the list is read is in both, and is dropped as known the second time.
  const position = await b.position(c);
  const wanted = Math.max(known.at - SLACK_MS, known.began - NEAR_MS);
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

/** Where a watch goes on. Under another switching on, or in the mailbox of somebody else, it begins. */
function placeIn(
  known: Armed | State | null,
  { binding, activation, since }: Under,
  { armed, at }: { armed: number; at: number },
): State {
  const place = known !== null && 'position' in known && known.activation === activation ? known : null;
  if (place?.binding === binding) return place;
  // What lies in the mailbox of somebody else was never waited for, whenever it came.
  const began = place === null ? Math.max(armed, since) : at;
  return { ...{ armed, position: null, at: began, began }, ...{ binding, activation, seen: [] } };
}
/** The mail that a firing is about, wherever it lies now: one that was moved can have another id, and is the same (rule 39). */
async function whereNow(b: MailBackend, c: Credentials, { id, mark }: Named): Promise<Whole | null> {
  const there = await orGone(b.message(c, id));
  if (there !== null || mark === null || b.moved === undefined) return there;
  return b.moved(c, mark.date, (h) => h.sameAs !== undefined && short(h.sameAs) === mark.name);
}

/** What a key says of its mail. `mark`: what tells the same one where its id does not last. */
interface Named {
  id: string;
  mark: { name: string; date: number } | null;
}
/**
 * Made of the id of the provider, as a sender chooses the `Message-ID` (rule 10), and of the switching on under which it was
 * found.
 */
function keyOf(account: string, activation: string, { id, sameAs, date }: Whole): string {
  const mark = sameAs === undefined ? '' : `~${short(sameAs)}.${date}:`;
  return `${prefixOf(account, activation)}${mark}${id}`;
}
const prefixOf = (account: string, activation: string): string => `mail:${account}:${activation}:`;
const isOf = (key: string, account: string, activation: string): boolean =>
  key.startsWith(prefixOf(account, activation));
function namedIn(key: string): Named | null {
  const [, name, date, id] = /^mail:[^:]+:[^:]+:(?:~([\w-]{16})\.(\d{1,16}):)?(.+)$/s.exec(key) ?? [];
  if (id === undefined) return null;
  return { id, mark: name === undefined ? null : { name, date: Number(date) } };
}
/** A short name for an id that can be long. It names nothing outside of one account. */
const short = (id: string): string => createHash('sha256').update(id).digest('base64url').slice(0, 16);
const stateOf = (s: State): Json => ({ ...s });
const armedOf = (armed: number): JsonObject => ({ armed });
/** The Watcher counts no failure for it and asks again a little later. */
const unreachable = (): XinuError =>
  new XinuError('tool_failed', 'the mail cannot be reached now', { reason: 'offline' });
/** Nor for a sign-in in between: the next look is one of the new sign-in. */
const orUnreachable = (e: unknown): unknown =>
  reasonIn(e) === 'server_unreachable' || (e instanceof XinuError && e.code === 'superseded')
    ? unreachable()
    : e;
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
