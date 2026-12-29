import type { Json, JsonObject, Labels } from '@xinu/proto';
import { during } from '../../connections/calls.ts';
import { mustBeSignIn, rootOf, signInOf } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Trigger } from '../../scheduler/automation.ts';
import type { StillTrue } from '../../scheduler/registries.ts';
import type { FoundFiring, Look, TriggerSource, Watch } from '../../scheduler/triggers/port.ts';
import type { Protection } from '../../protection/module.ts';
import type { Store } from '../../store/index.ts';
import { partBehind } from '../shared/account-work.ts';
import { bookingFile } from '../shared/booking-files.ts';
import { confirmedAudience, isKnown, sourceRef } from '../shared/handles.ts';
import { type MessageFacts, type NewItem, eventOf, filterOf, matches } from '../shared/message-source.ts';
import { botOf, givenAt, isFromNamed } from './bots-own.ts';
import { type InDoubt, tellMissed } from './gaps.ts';
import { type MailConnector, notedFrom, ownOf, reasonIn } from './index.ts';
import { SEEN_MS, type Why, judged, listedFrom, markOf, namesOf, short } from './news.ts';
import { activationOf } from './switches.ts';
import type { Changes, Lost, MailBackend, Whole } from './types.ts';
import { readAddress } from './whose.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How far back a mailbox is read whose position is lost (rule 10). */
export const MOST_BACK_MS = 7 * 24 * HOUR;
const MOST_FOUND = 2000;
/** So many mails are read in one look. */
const AT_ONCE = 20;
/** Several automations that wait for the same mailbox ask it once. */
const SHARED_MS = 30_000;
/**
 * So long it is looked for mails that are not where they were, counted from the question right before the work, which has 30
 * seconds. After that the others found with them begin.
 */
const SEARCH_MS = 20_000;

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
  /** Short names of the mails that were looked at lately, and when, or the time of the mail where that is later. */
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
  /** Null while that part is off. */
  protection?: () => Protection | null;
}

/** The row of mail behind the account that a trigger names, which may be the whole connection that it is a part of. */
export const mailBehind = (r: Reader, id: string): Account | null => partBehind(r, id, 'mail');
/** Under which switching on by the owner new mail starts work here now, by a short name, and since when. Null: it starts none. */
function activationIn(r: Reader, { trigger }: Watch<ByMessage>): { name: string; since: number } | null {
  const a = mailBehind(r, trigger.account);
  const now = a === null ? null : (givenAt(r, a.id) ?? activationOf(r, a.id, 'starts_work'));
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
  check(r: Reader, { bot, trigger, space }: Watch<ByMessage>): void {
    const a = mailBehind(r, trigger.account);
    if (a === null || a.space !== space)
      throw new XinuError('invalid_argument', 'this connection has no mail', { field: 'trigger.account' });
    filterOf(trigger.filter, 'trigger.filter');
    const owner = botOf(r, a.id);
    if (owner !== null && owner !== bot)
      throw new XinuError('invalid_argument', 'this mailbox is the own address of another bot', {
        field: 'trigger.account',
      });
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
  async #whoseNow(w: Watch<ByMessage>, signal?: AbortSignal): Promise<Under | null> {
    await this.#knowsWhose(w, signal);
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
  async #knowsWhose({ trigger }: Watch<ByMessage>, signal?: AbortSignal): Promise<void> {
    const unread = (): Account | null =>
      this.#p.store().readTx((r) => {
        const a = mailBehind(r, trigger.account);
        return a === null || !works(a) || notedFrom(r, a) !== null ? null : a;
      });
    const a = unread();
    // Its place stays, and where it is not read by then it is looked at a little later.
    if (a !== null) await readAddress(this.#p, a, signal);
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
    const all = judged(wholes, {
      ...{ began: known.began, from: news.since ?? known.at - SEEN_MS, now: this.#p.clock.now() },
      ...{ isListed: news.since !== null, seen },
    });
    const found = this.#p.store().readTx((r) => {
      // Whose mail it is has to be asked anew after a sign-in in between.
      mustBeSignIn(r, a, signIn);
      // It was switched off while the service was asked, and maybe on again.
      if (activationIn(r, w)?.name !== activation) return null;
      const isOfBot = botOf(r, a.id) !== null;
      return (
        all
          .filter(({ verdict: { is } }) => is === 'news' || is === 'in_doubt')
          .filter(({ m }) => !isOfBot || isFromNamed(r, a.id, m))
          .map(({ m, verdict }) => ({ m, verdict, item: this.#itemOf(r, a, activation, m) }))
          .filter(({ m, item }) => matches(filter, item.facts, isFromSelf(a, m)))
          // Whoever was blocked starts nothing, whatever a filter says.
          .filter(
            ({ m }) => this.#p.protection?.()?.isBlocked(r, 'mail', m.from?.handle.value ?? '') !== true,
          )
      );
    });
    if (found === null) return { firings: [], state: armedOf(known.armed) };
    // Also of a mail that starts nothing here: the owner hears of it before they read it.
    const came = all.filter(({ verdict: { is } }) => is === 'news').map(({ m }) => m);
    this.#p.protection?.()?.mails(
      a,
      came.map((w) => ({ w, m: this.#p.mail.message(a, w) })),
    );
    const firings = found.flatMap(({ verdict, item }) => (verdict.is === 'news' ? [firingOf(a, item)] : []));
    const doubtful = found.flatMap(({ m, verdict }) =>
      verdict.is === 'in_doubt' ? [doubtOf(m, verdict.why)] : [],
    );
    const names = [...known.seen, ...namesOf(ids, all, at)];
    const hasMore = fresh.length > ids.length;
    tellMissed(this.#p, a, w, { doubtful, gap: hasMore ? null : news.gap });
    // The place moves with the last of them, so that a crash in between finds the rest again.
    if (hasMore) return { firings, state: stateOf({ ...known, seen: names }), more: true };
    const lately = names.filter(([, when]) => when >= at - SEEN_MS);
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
  async confirm(w: Watch<ByMessage>, keys: readonly string[], signal: AbortSignal): Promise<StillTrue> {
    const over = new AbortController();
    const timer = this.#p.clock.setTimer(SEARCH_MS, () => over.abort());
    try {
      const deadline = AbortSignal.any([signal, over.signal]);
      const now = await this.#whoseNow(w, deadline);
      if (now === null) return { keys: [] };
      const { a, signIn, activation } = now;
      const asked = keys.flatMap((key) => (isOf(key, a.id, activation) ? (namedIn(key) ?? []) : []));
      if (asked.length === 0) return { keys: [] };
      const { here, unsure } = await this.#p.mail.at(a, (b, c) => whereNow(b, c, asked, over.signal), {
        ...{ signIn, signal },
      });
      // Right before the end: whoever has asked is told nothing any more, and asks again.
      signal.throwIfAborted();
      // A change of sign-in invalidates even a partial answer.
      this.#p.store().readTx((r) => mustBeSignIn(r, a, signIn));
      const doubtful = unsure.map(({ mark, id, why }) => ({
        ...{ name: short(id), at: mark?.date ?? this.#p.clock.now(), why },
      }));
      if (doubtful.length > 0) tellMissed(this.#p, a, w, { doubtful, gap: null });
      const as = this.#p
        .store()
        .readTx((r) =>
          Object.fromEntries(
            [...here]
              .filter(([named, m]) => m.id !== named.id)
              .map(([{ key }, m]) => [
                key,
                eventOf('mail', this.#itemOf(r, a, activation, m)) as unknown as JsonObject,
              ]),
          ),
        );
      return { keys: asked.filter((n) => here.has(n)).map(({ key }) => key), as };
    } finally {
      timer.cancel();
    }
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
      ...(w.attachments.some((f) => bookingFile(f) !== null) ? { hasBookingFile: true as const } : {}),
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
  const wanted = listedFrom({ began: known.began, at: known.at, isFirst: known.position === null });
  const since = Math.max(wanted, now - MOST_BACK_MS);
  const { ids, all } = await b.inboxSince(c, since, MOST_FOUND);
  const to = all ? since : now;
  const gap = to > known.at ? { from: known.at, to } : null;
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
/**
 * The mails that firings are about, wherever they lie now: one that was moved can have another id, and is the same (rule 39).
 * One that stands where it was and is marked as deleted there can have been moved as well, by a program that makes a copy
 * first. Unfinished reads, incomplete searches and ambiguous replacements are reported separately from deletions.
 */
async function whereNow(
  b: MailBackend,
  c: Credentials,
  all: readonly Named[],
  over: AbortSignal,
): Promise<{ here: Map<Named, Whole>; unsure: (Named & { why: Why })[] }> {
  const here = new Map<Named, Whole>();
  const signal = AbortSignal.any([over, ...(c.signal === undefined ? [] : [c.signal])]);
  const under = during(signal, c);
  const left = new Map(all.map((n) => [n.id, n]));
  const lost = new Map<Lost, Named>();
  // No entry means no live candidate. Null means that headers matched but no complete body did.
  const candidates = new Map<Named, Whole | null>();
  const ambiguous = new Set<Named>();
  const original = (id: string, m: Whole | null): void => {
    const named = left.get(id);
    if (named === undefined) return;
    left.delete(id);
    const { mark } = named;
    if (m !== null && !m.away) here.set(named, m);
    else if (mark !== null) lost.set({ date: mark.date, isIt: (h) => markOf(h) === mark.name }, named);
  };
  const found = (which: Lost, m: Whole): void => {
    const named = lost.get(which);
    if (named === undefined) return;
    if (m.alike === undefined) {
      here.set(named, m);
      return;
    }
    const previous = candidates.get(named) ?? null;
    if (!canCompareBody(m) || !named.mark?.body) ambiguous.add(named);
    else if (bodyOf(m) === named.mark.body) {
      if (previous !== null && previous.id !== m.id) ambiguous.add(named);
      candidates.set(named, m);
      return;
    }
    candidates.set(named, previous);
  };
  let complete = false;
  try {
    if (b.originals !== undefined) await b.originals(under, [...left.keys()], original);
    else {
      for (const id of left.keys()) original(id, await orGone(b.message(under, id)));
    }
    complete = lost.size === 0 || b.moved === undefined || (await b.moved(under, [...lost.keys()], found));
  } catch (e) {
    // Without a confirmed mail, let the scheduler retry the firing instead of treating it as gone.
    if (here.size === 0) throw e;
    if (c.signal?.aborted === true || (!over.aborted && reasonIn(e) !== 'server_unreachable')) throw e;
  }
  const unsure: (Named & { why: Why })[] = [...left.values()].map((n) => ({ ...n, why: 'unread' as const }));
  for (const named of lost.values()) {
    if (here.has(named)) continue;
    const match = candidates.get(named);
    if (complete && match === undefined) continue;
    if (complete && match && !ambiguous.has(named)) here.set(named, match);
    else unsure.push({ ...named, why: complete ? 'replacement' : 'moved' });
  }
  return { here, unsure };
}

/** What a key says of its mail. `mark`: what tells the same one where its id does not last. */
interface Named {
  key: string;
  id: string;
  mark: { name: string; date: number; body: string | null } | null;
}
// Covering text says nothing about the bytes of an attachment, even one with the same name and size.
function canCompareBody(m: Whole): boolean {
  return !m.body.cut && m.attachments.length === 0;
}
function bodyOf(m: Whole): string {
  return short(JSON.stringify([m.body.text, m.body.html]));
}
/**
 * Made of the id of the provider, as a sender chooses the `Message-ID` (rule 10), and of the switching on under which it was
 * found.
 */
function keyOf(account: string, activation: string, m: Whole): string {
  const mark = markOf(m);
  const body = m.alike === undefined || !canCompareBody(m) ? '' : `.${bodyOf(m)}`;
  return `${prefixOf(account, activation)}${mark === null ? '' : `~${mark}.${m.date}${body}:`}${m.id}`;
}
const prefixOf = (account: string, activation: string): string => `mail:${account}:${activation}:`;
const isOf = (key: string, account: string, activation: string): boolean =>
  key.startsWith(prefixOf(account, activation));
function namedIn(key: string): Named | null {
  const [, name, date, body, id] =
    /^mail:[^:]+:[^:]+:(?:~([\w-]{16})\.(\d{1,16})(?:\.([\w-]{16}))?:)?(.+)$/s.exec(key) ?? [];
  if (id === undefined) return null;
  return { key, id, mark: name === undefined ? null : { name, date: Number(date), body: body ?? null } };
}
const doubtOf = (m: Whole, why: Why): InDoubt => ({ name: markOf(m) ?? short(m.id), at: m.date, why });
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
