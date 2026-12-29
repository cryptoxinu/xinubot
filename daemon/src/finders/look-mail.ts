import { SPACES } from '../bots/names.ts';
import type { Account } from '../connections/types.ts';
import {
  type Head,
  type MailConnector,
  WasStopped,
  type Whole,
  needsOwner,
  ownOf,
} from '../connectors/mail/index.ts';
import { linkOf } from '../connectors/mail/waiting.ts';
import { isKnown, sourceRef } from '../connectors/shared/handles.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Finds } from './book.ts';
import { putFirstCard } from './first-look.ts';
import { type Asked, type Judge, type Verdict, isJudgeable, roomFor } from './judge.ts';
import {
  type Guess,
  type Read,
  filesOf,
  guessesIn,
  hasArrived,
  houseOf,
  isCancelled,
  isOfPeople,
  isReceiptOf,
  keptBy,
  linesFor,
  linksOf,
  provenHouse,
} from './kinds/mail.ts';
import { type Looked, type Later, againAt, keepLook, lookedAt } from './looked.ts';
import { IS_OPEN, OPEN, findsWhere, openOf, readFind } from './rows.ts';
import type { Candidate, Fields, Find, NoticedKind } from './types.ts';
import { dayWords } from './words.ts';
import { without } from '../voices/without.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Mails read in one look: a mailbox takes that many questions, and nobody waits for it. */
const MOST_READ = 40;
const MOST_FIRST_READ = 100;
/** Of the first look, for each side of the mailbox: thirteen months, so that what comes once a year is among them. */
const FIRST_DAYS = 395;
const FIRST_SENT_DAYS = 30;
const MOST_FIRST = 400;
const MOST_FIRST_SENT = 100;
const MOST_SENT = 200;
/** Whoever waits is looked for outside of that conversation too, and again after so long. */
const CHECK_MS = 6 * HOUR;
const MOST_CHECKS = 20;
/** The owner has answered so often that how long they take says something. */
const LEAST_ANSWERS = 3;
/** Where so many in a row cannot be read it is the service, and not one of them. */
const MOST_FAILED = 5;
const MOST_BLANK = 3;
const MOST_LINKS = 30;
/** Newer mails of a sender that are looked at when an older one of theirs is only now a find. */
const MOST_SINCE = 5;

export interface MailLookParts {
  clock: Clock;
  store: () => Store;
  log: () => Logger;
  finds: Finds;
  mail: () => MailConnector | null;
  judge: Judge;
  /** The owner can turn all of this off while a look is on. Then nothing of that look is written or asked. */
  isOn: () => boolean;
}

/** One mail of this look, and what becomes of it. */
interface Seen {
  r: Read;
  guesses: Guess[];
  /** So often it was tried before. */
  tries: number;
  /** Not of what is new: it comes from what was left of an earlier look. */
  isLate: boolean;
  /** There was no room for it in the one request of this look. */
  hasNoRoom: boolean;
  verdict: Verdict | null;
  /** Of an own mail, by the promise that it may keep. */
  kept: Map<string, boolean>;
}
interface Gathered {
  a: Account;
  now: number;
  looked: Looked;
  seen: Seen[];
  later: Later[];
  /** Read in this look, whatever became of them. */
  read: number;
}
type Item = { of: Seen; asked: Asked; promise?: string };

/** A shared thread alone never proves who answered. */
export function answeredBy(h: Head, kind: NoticedKind, fields: Fields): boolean {
  if (h.draft || h.away || h.automatic || h.date <= (fields.askedAt ?? 0)) return false;
  const who = fields.handles ?? [fields.handle ?? ''];
  if (kind === 'waits_for_you') return h.sent && [...h.to, ...h.cc].some((p) => who.includes(p.handle.value));
  return !h.sent && h.authenticated === 'pass' && h.from !== null && who.includes(h.from.handle.value);
}
export const possibleReply = (h: Head, kind: NoticedKind, fields: Fields): boolean =>
  kind === 'no_answer' &&
  h.authenticated === 'none' &&
  answeredBy({ ...h, authenticated: 'pass' }, kind, fields);
export function withdraw(
  t: Tx,
  finds: Finds,
  space: string,
  account: string,
  id: string,
  kinds: NoticedKind[],
): void {
  for (const kind of kinds)
    for (const f of openOf(t, space, kind))
      if (
        f.state !== 'yes' &&
        ((f.accountId === account && f.fields.messageId === id) ||
          f.from.some((s) => s.accountId === account && s.messageId === id))
      )
        finds.drop(t, f);
}
/** Read what is new, then judge the uncertain cases together, once per space. */
export class MailLook {
  readonly #p: MailLookParts;
  constructor(p: MailLookParts) {
    this.#p = p;
  }

  run = async (signal: AbortSignal = new AbortController().signal): Promise<void> => {
    const mail = this.#p.mail();
    if (mail === null) return;
    for (const space of SPACES) {
      const all: Gathered[] = [];
      const each = async (a: Account, work: () => Promise<void>): Promise<void> => {
        try {
          await work();
        } catch (e) {
          // The owner gets one card for an account that needs them, from who keeps the accounts.
          if (!(e instanceof WasStopped) && !needsOwner(e))
            this.#p.log().error('finders.mail', e, { account: a.id });
        }
      };
      for (const a of mail.accounts(space))
        if (a.state === 'ok' && !a.paused)
          await each(a, async () => void all.push(await this.#gather(mail, a)));
      if (!this.#p.isOn()) return;
      await this.#judged(space, all, signal);
      if (signal.aborted) return;
      for (const g of all) await each(g.a, () => this.#settle(mail, g));
    }
  };

  async #gather(mail: MailConnector, a: Account): Promise<Gathered> {
    const now = this.#p.clock.now();
    const before = this.#p.store().readTx((r) => lookedAt(r, a.id));
    const looked = before === null ? await this.#begin(mail, a, now) : await this.#more(mail, a, before, now);
    // Kept before anything is read, so that nothing of a first look is told while it is on.
    if (before === null) this.#p.store().tx((t) => keepLook(t, a.id, looked, now));
    const most = looked.first === undefined ? MOST_READ : MOST_FIRST_READ;
    const due = (looked.later ?? [])
      .filter((l) => l.at <= now)
      .slice(0, Math.max(most / 2, most - looked.pending.length));
    const fresh = looked.pending.slice(0, most - due.length).map((id): Later => ({ id, tries: 0, at: now }));
    const seen: Seen[] = [];
    const failed: Later[] = [];
    let [read, inRow] = [0, 0];
    const all = [...fresh, ...due];
    const dueNow = new Set(due.map((x) => x.id));
    for (const { id, tries } of all) {
      if (inRow === MOST_FAILED) break;
      read++;
      try {
        const r = await this.#read(mail, a, id);
        inRow = 0;
        if (r === null) continue;
        const [guesses, isLate] = [guessesIn(r), dueNow.has(id)];
        seen.push({ r, tries, isLate, guesses, hasNoRoom: false, verdict: null, kept: new Map() });
      } catch (e) {
        if (e instanceof WasStopped || needsOwner(e)) throw e;
        // One mail that nobody can read takes nothing from the others.
        this.#p.log().error('finders.mail_one', e, { account: a.id });
        inRow++;
        const again = againAt(id, tries + 1, now);
        if (again !== null) failed.push(again);
      }
    }
    // The service itself does not answer: all of it is asked for again, a few times.
    const isBlank = failed.length > 0 && failed.length === read && (looked.blank ?? 0) < MOST_BLANK;
    if (isBlank) {
      const blank = (looked.blank ?? 0) + 1;
      this.#p.store().tx((t) => keepLook(t, a.id, { ...looked, blank }, now));
      throw new Error('no mail of this account could be read');
    }
    const taken = new Set(all.slice(0, read).map((x) => x.id));
    const rest = without(looked, 'blank');
    return {
      ...{ a, now, read, seen: seen.sort((x, y) => x.r.w.date - y.r.w.date) },
      looked: { ...rest, pending: looked.pending.filter((id) => !taken.has(id)) },
      later: [
        ...(looked.later ?? []).filter((l) => !dueNow.has(l.id) || !taken.has(l.id)),
        ...failed.filter((f) => !(looked.later ?? []).some((l) => l.id === f.id && !dueNow.has(l.id))),
      ],
    };
  }
  async #begin(mail: MailConnector, a: Account, now: number): Promise<Looked> {
    const after = dayOf(now - FIRST_DAYS * DAY, 'UTC').name;
    return mail.at(a, async (b, c) => {
      const position = await b.position(c);
      const found = await b.search(c, { after }, MOST_FIRST);
      const heads: Head[] = found.filter((h) => !h.sent && !h.draft && !h.away);
      const sent: Head[] = [];
      for await (const h of b.sentHeads(c, now - FIRST_SENT_DAYS * DAY, MOST_FIRST_SENT)) sent.push(h);
      const pending = [...new Set([...heads, ...sent].sort((x, y) => x.date - y.date).map((h) => h.id))];
      const isCut = found.length >= MOST_FIRST || sent.length >= MOST_FIRST_SENT;
      const first = { read: 0, of: pending.length, ...(isCut ? { isCut } : {}) };
      return { position, sentTo: now, at: now, pending, first, seen: sent.map((h) => h.id) };
    });
  }
  async #more(mail: MailConnector, a: Account, before: Looked, now: number): Promise<Looked> {
    return mail.at(a, async (b, c) => {
      const changes = await b.changes(c, before.position);
      const came = changes.lost
        ? { ids: (await b.inboxSince(c, before.at, MOST_FIRST)).ids, position: await b.position(c) }
        : changes;
      const sent: Head[] = [];
      // A service gives what was just sent a moment late, so the last hour is asked for again.
      for await (const h of b.sentHeads(c, before.sentTo - HOUR, MOST_SENT)) sent.push(h);
      const known = new Set(before.seen ?? []);
      const fresh = sent.toReversed().flatMap((h) => (known.has(h.id) ? [] : [h.id]));
      const pending = [...new Set([...before.pending, ...came.ids, ...fresh])];
      const sentTo = Math.max(before.sentTo, ...sent.map((h) => h.date));
      return { ...before, position: came.position, sentTo, at: now, pending, seen: sent.map((h) => h.id) };
    });
  }

  /** Null: it was moved or deleted since, or it is a draft or spam. */
  async #read(mail: MailConnector, a: Account, id: string): Promise<Read | null> {
    const w = await optionalMail(mail.at(a, (b, c) => b.message(c, id)));
    if (w === null || w.draft || w.spam) return null;
    const r = this.#readOf(mail, a, w);
    const house = provenHouse(r);
    // Whether they have written before counts only for what a stranger could make up.
    const isAsked =
      !w.sent && house !== null && guessesIn({ ...r, wasBefore: true }).some((g) => !isOfPeople(g.kind));
    return isAsked && (await this.#wasBefore(mail, a, w, house)) ? { ...r, wasBefore: true } : r;
  }
  #readOf(mail: MailConnector, a: Account, w: Whole): Read {
    const { store, clock } = this.#p;
    const m = mail.message(a, w);
    return store().readTx((t): Read => {
      const zone = ownerZone(t);
      const now = clock.now();
      const takes = w.from === null ? null : usual(answeredBefore(t, a.space, w.from.handle.value));
      return {
        ...{ w, m, own: ownOf(a), now, zone, wasBefore: false, space: a.space, accountId: a.id },
        link: linkOf(a, w),
        ...{ day: dayOf(w.date, zone).name, today: dayOf(now, zone).name },
        labels: {
          ...{ spaces: [a.space], private: true, untrusted: true },
          privateSources: [sourceRef(a.id, w.threadId)],
        },
        isKnown: (handle) => store().readTx((x) => isKnown(x, a.space, handle)),
        ...(takes === null ? {} : { takes }),
      };
    });
  }
  /** A first bill from somebody is what a fraud looks like. */
  async #wasBefore(mail: MailConnector, a: Account, w: Whole, house: string): Promise<boolean> {
    const before = dayOf(w.date, 'UTC').name;
    const heads = await mail.at(a, (b, c) => b.search(c, { from: house, before }, 5));
    return heads.some((h) => h.date < w.date && h.from !== null && houseOf(h.from.handle.value) === house);
  }

  /** One request for all that is new in a space. What has no room in it waits for the next look. */
  async #judged(space: string, all: readonly Gathered[], signal: AbortSignal): Promise<void> {
    const promises = this.#p.store().readTx((r) => openOf(r, space, 'promise'));
    const items = all.flatMap((g) => g.seen.flatMap((s) => itemsOf(s, promises)));
    const now = items.slice(0, roomFor(items.map((i) => i.asked)));
    for (const { of } of items.slice(now.length)) of.hasNoRoom = true;
    const verdicts = await this.#p.judge(
      space,
      now.map((i) => i.asked),
      signal,
    );
    for (const [n, { of, promise }] of now.entries()) {
      const said = verdicts[n] ?? null;
      if (said === null) continue;
      if (promise === undefined) of.verdict = said;
      else if ('isKept' in said) of.kept.set(promise, said.isKept);
    }
  }

  async #settle(mail: MailConnector, g: Gathered): Promise<void> {
    const { a, now, looked } = g;
    const later = [...g.later];
    for (const s of g.seen) {
      const { chosen, isOpen, denied } = decided(s);
      const made = chosen.flatMap(({ guess, line }) => guess.make(line) ?? guess.make(null) ?? []);
      this.#p.store().tx((t) => {
        if (!this.#p.isOn() || !isThere(t, a.id)) throw new WasStopped();
        this.#closes(t, s.r, s.kept);
        // What was told of it for want of a judge, and is nothing after all.
        withdraw(t, this.#p.finds, a.space, a.id, s.r.w.id, denied);
        for (const c of made) {
          const late = s.isLate && !isOfPeople(c.kind);
          this.#offer(t, late ? { ...c, fields: { ...c.fields, needsSince: true } } : c);
        }
      });
      const { id } = s.r.w;
      const again = !isOpen
        ? null
        : s.hasNoRoom
          ? { id, tries: s.tries, at: now }
          : againAt(id, s.tries + 1, now);
      if (again !== null) later.push(again);
    }
    const { first, ...rest } = looked;
    // Save the position before asking for any other mail. A first look still holds back the individual cards.
    const progress = first === undefined ? undefined : { ...first, read: first.read + g.read };
    this.#p.store().tx((t) => {
      if (!this.#p.isOn() || !isThere(t, a.id)) throw new WasStopped();
      keepLook(t, a.id, { ...rest, ...(progress === undefined ? {} : { first: progress }), later }, now);
    });
    if (progress !== undefined && (rest.pending.length > 0 || later.some((l) => l.at <= now))) return;
    await this.#check(mail, a);
    if (progress === undefined) return;
    this.#p.store().tx((t) => {
      if (!this.#p.isOn() || !isThere(t, a.id)) throw new WasStopped();
      keepLook(t, a.id, { ...rest, later }, now);
      putFirstCard(t, this.#p.finds, {
        ...{ a, read: progress.read, now: this.#p.clock.now() },
        isPart: progress.isCut === true || later.length > 0,
      });
    });
  }
  /** What came from there since then was read before this was a find. */
  async #since(mail: MailConnector, a: Account, f: Find): Promise<void> {
    const { domain, askedAt } = f.fields;
    if (domain === undefined || askedAt === undefined) return;
    const heads = await mail.at(a, (b, c) =>
      b.search(c, { from: domain, after: dayOf(askedAt, 'UTC').name }, 20),
    );
    const newer = heads.filter((h) => h.date > askedAt && !h.sent).slice(0, MOST_SINCE);
    for (const h of newer) {
      const w = await optionalMail(mail.at(a, (b, c) => b.message(c, h.id)));
      if (w === null || w.spam || w.draft) continue;
      this.#p.store().tx((t) => {
        if (!this.#p.isOn() || !isThere(t, a.id)) throw new WasStopped();
        this.#closes(t, this.#readOf(mail, a, w), new Map());
      });
    }
    this.#p.store().tx((t) => {
      const current = this.#current(t, a, f);
      if (current !== null) this.#p.finds.mark(t, current, { needsSince: false, failedAt: 0 });
    });
  }

  /** Of one conversation one question waits, on either side: a new one of the owner takes the place of the last. */
  #offer(t: Tx, c: Candidate): void {
    const { finds } = this.#p;
    const isTalk = c.kind === 'no_answer' || c.kind === 'waits_for_you';
    const others = isTalk ? openOf(t, c.space, c.kind).filter((f) => isOf(f, c)) : [];
    if (c.kind === 'waits_for_you' && others.length > 0) return;
    const said = finds.offer(t, c);
    if (said === 'made') for (const f of others) finds.drop(t, f);
  }

  /** What this mail puts an end to. `kept`: what a model has said of the promises that it may keep. */
  #closes(t: Tx, r: Read, kept: ReadonlyMap<string, boolean>): void {
    const { finds } = this.#p;
    const { w, space, accountId } = r;
    const when = dayWords(r.day, r.today);
    if (w.sent) {
      for (const f of openOf(t, space, 'waits_for_you')) {
        const { askedAt = 0 } = f.fields;
        if (answeredBy(w, f.kind, f.fields))
          finds.close(t, f, `You wrote to them on ${when}.`, { answeredMs: w.date - askedAt });
      }
      for (const f of openOf(t, space, 'promise')) this.#keeps(t, r, f, kept.get(f.id));
      return;
    }
    if (!w.automatic && !r.own.includes(w.from?.handle.value ?? ''))
      for (const f of openOf(t, space, 'no_answer'))
        if (f.from.some((s) => s.accountId === accountId && s.threadId === w.threadId)) {
          if (answeredBy(w, f.kind, f.fields))
            finds.close(t, f, `${f.fields.who ?? 'Somebody'} answered on ${when}.`);
          else if (possibleReply(w, f.kind, f.fields)) finds.uncertainReply(t, f);
        }
    const after = (f: Find): boolean => w.date > (f.fields.askedAt ?? 0);
    // One receipt is for one bill: where the same number stands on the bills of two months, for the earlier one.
    const [paid] = openOf(t, space, 'bill')
      .filter((f) => after(f) && isReceiptOf(r, f))
      .sort((x, y) => (x.clock ?? 0) - (y.clock ?? 0));
    if (paid !== undefined) finds.close(t, paid, `They wrote on ${when} that it is paid.`);
    for (const f of openOf(t, space, 'renewal').filter(after))
      if (isCancelled(r, f)) finds.close(t, f, `They wrote on ${when} that it is cancelled.`);
    const delivered = openOf(t, space, 'delivery').filter((f) => after(f) && hasArrived(r, f));
    const [one] = delivered;
    if (one && delivered.length === 1) finds.close(t, one, `They wrote on ${when} that it was delivered.`);
  }
  /** A later mail of the owner's own to whom something was promised. True: nothing more is to be looked at for it. */
  #keeps(t: Tx, r: Read, f: Find, judged: boolean | undefined): boolean {
    const { finds } = this.#p;
    const said = keptBy(r, f);
    if (said === 'no') return false;
    if (said === 'yes' || (said === 'perhaps' && judged === true)) {
      finds.close(t, f, `You wrote to them on ${dayWords(r.day, r.today)}, and that did it.`);
      return true;
    }
    const { openAt = 0, links = [] } = f.fields;
    const seen = {
      links: [...new Set([...links, ...linksOf(r)])].slice(-MOST_LINKS),
      ...(judged === false ? { openAt: Math.max(r.w.date, openAt) } : {}),
    };
    finds.mark(t, f, seen);
    if (judged !== false && r.w.date > openAt) finds.doubt(t, { ...f, fields: { ...f.fields, ...seen } });
    return false;
  }

  /** Right before it is told, and later again: the answer can lie in another folder, or in another conversation. */
  async #check(mail: MailConnector, a: Account): Promise<void> {
    const { store, clock, finds } = this.#p;
    const now = clock.now();
    const due = store()
      .readTx((r) =>
        findsWhere(
          r,
          `account_id = ? AND ${IS_OPEN} AND ((kind IN ('waits_for_you', 'no_answer', 'promise')
             AND shows_at <= ?) OR fields ->> 'needsSince' = 1)
             ORDER BY ifnull(fields ->> 'failedAt', 0), shows_at, id`,
          [a.id, now + HOUR],
        ),
      )
      .filter((f) => now - (f.fields.checkedAt ?? 0) >= CHECK_MS)
      .slice(0, MOST_CHECKS);
    for (const f of due) {
      if (!this.#p.isOn()) throw new WasStopped();
      try {
        if (f.fields.needsSince) await this.#since(mail, a, f);
        else if (f.kind === 'promise') await this.#checkPromise(mail, a, f, now);
        else await this.#checkAnswer(mail, a, f, now);
      } catch (e) {
        if (e instanceof WasStopped || needsOwner(e)) throw e;
        const gone = e instanceof XinuError && e.code === 'not_found';
        if (!gone) this.#p.log().error('finders.mail_check', e, { account: a.id });
        store().tx((t) => {
          const current = this.#current(t, a, f);
          if (current === null) return;
          if (gone) finds.drop(t, current);
          else finds.mark(t, current, { failedAt: now });
        });
      }
    }
  }
  // The owner may have switched off, dismissed it or prepared something during a request.
  #current(t: Tx, a: Account, f: Find): Find | null {
    if (!this.#p.isOn() || !isThere(t, a.id)) throw new WasStopped();
    const current = readFind(t, f.id);
    return current !== null && OPEN.includes(current.state) ? current : null;
  }

  async #checkAnswer(mail: MailConnector, a: Account, f: Find, now: number): Promise<void> {
    const { store, finds } = this.#p;
    const { handle = '', askedAt = 0, threadId = '' } = f.fields;
    const answer = await mail.at(a, async (b, c) => {
      const thread = await b.thread(c, threadId, 30);
      const isIt = (h: Head): boolean => answeredBy(h, f.kind, f.fields);
      const inside = thread.find(isIt);
      if (inside !== undefined) return inside;
      const heads =
        f.kind === 'waits_for_you'
          ? await b.sentTo(c, handle, askedAt, 5)
          : [await b.newestFrom(c, handle, askedAt)];
      return (
        heads.find((h) => h !== null && isIt(h)) ??
        [...thread, ...heads].find((h) => h !== null && possibleReply(h, f.kind, f.fields)) ??
        null
      );
    });
    store().tx((t) => {
      const current = this.#current(t, a, f);
      if (current === null) return;
      if (answer === null) finds.mark(t, current, { checkedAt: now, failedAt: 0 });
      else if (possibleReply(answer, f.kind, f.fields)) finds.uncertainReply(t, current);
      else if (f.kind === 'waits_for_you')
        finds.close(t, current, 'You have written to them since.', { answeredMs: answer.date - askedAt });
      else finds.close(t, current, `${f.fields.who ?? 'Somebody'} has written since.`);
    });
  }
  async #checkPromise(mail: MailConnector, a: Account, f: Find, now: number): Promise<void> {
    const { handle = '', handles = [handle], askedAt = 0, checkedAt = 0, threadId = '' } = f.fields;
    const since = Math.max(askedAt, checkedAt - HOUR);
    const mails = await mail.at(a, async (b, c) => {
      const inside = (await b.thread(c, threadId, 30)).filter((w) => w.sent);
      const heads: Head[] = [];
      for (const h of handles) heads.push(...(await b.sentTo(c, h, since, 5)));
      const others = new Set(heads.map((h) => h.id).filter((id) => !inside.some((w) => w.id === id)));
      const all = [...inside];
      for (const id of others) {
        const w = await optionalMail(b.message(c, id));
        if (w !== null) all.push(w);
      }
      return all.filter((w) => w.date > since && !w.draft).sort((x, y) => x.date - y.date);
    });
    const { store, finds } = this.#p;
    const reads = mails.map((w) => this.#readOf(mail, a, w));
    store().tx((t) => {
      const current = this.#current(t, a, f);
      if (current === null) return;
      finds.mark(t, current, { checkedAt: now, failedAt: 0 });
      for (const r of reads) {
        const [open] = findsWhere(t, "id = ? AND state IN ('found', 'told', 'yes')", [f.id]);
        if (open === undefined || this.#keeps(t, r, open, undefined)) return;
      }
    });
  }
}

// A later mail may itself have gone away. Only a missing conversation ends the find.
export async function optionalMail(read: Promise<Whole>): Promise<Whole | null> {
  try {
    return await read;
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return null;
    throw e;
  }
}

/** What a model is asked about one mail. */
export const askedOf = (r: Read, guesses: readonly Guess[]): Asked => ({
  ...{ may: guesses.map((g) => g.kind).filter(isJudgeable) },
  ...{
    from: r.w.sent ? ('owner' as const) : r.w.automatic ? ('company' as const) : ('person' as const),
    ...{ subject: r.m.subject, lines: linesFor(r) },
    files: filesOf(r).map((name) => name.slice(0, 100)),
  },
});
function itemsOf(of: Seen, promises: readonly Find[]): Item[] {
  const { r, guesses } = of;
  const asked = askedOf(r, guesses);
  return [
    ...(asked.may.length === 0 ? [] : [{ of, asked }]),
    ...promises
      .filter((f) => keptBy(r, f) === 'perhaps')
      .map((f) => ({ of, promise: f.id, asked: { ...asked, may: [], promised: f.quote ?? f.title } })),
  ];
}
interface Decided {
  chosen: { guess: Guess; line: string | null }[];
  /** Somebody still has to judge it. */
  isOpen: boolean;
  denied: Guess['kind'][];
}
/** Without a judge only what is sure counts. A whole bill stands whatever a judge says of it. */
export function decided({ guesses, verdict }: Pick<Seen, 'guesses' | 'verdict'>): Decided {
  const isWhole = (g: Guess): boolean => g.isSure && g.kind === 'bill';
  if (verdict === null || !('kinds' in verdict)) {
    const first = guesses.find((g) => g.isSure && !isOfPeople(g.kind));
    return {
      chosen: guesses
        .filter((g) => g.isSure && (isOfPeople(g.kind) || g === first))
        .map((guess) => ({ guess, line: null })),
      isOpen: guesses.some((g) => !isWhole(g)),
      denied: [],
    };
  }
  const all = guesses.flatMap((guess) => {
    const said = verdict.kinds.find((k) => k.is === guess.kind);
    return said === undefined && !isWhole(guess) ? [] : [{ guess, line: said?.line ?? null }];
  });
  // One mail of a sender that says two things is about one of them: a bill first.
  const [ofSender, ...others] = all.filter((x) => !isOfPeople(x.guess.kind));
  const chosen = all.filter((x) => !others.includes(x) || x === ofSender);
  const kinds = new Set(chosen.map((x) => x.guess.kind));
  return { chosen, isOpen: false, denied: guesses.map((g) => g.kind).filter((k) => !kinds.has(k)) };
}

const isThere = (t: Tx, accountId: string): boolean =>
  t.prepare("SELECT 1 AS n FROM accounts WHERE id = ? AND state = 'ok' AND paused = 0").get([accountId]) !==
  undefined;
const isOf = (f: Find, c: Candidate): boolean =>
  f.accountId === (c.accountId ?? null) && f.fields.threadId === c.fields.threadId;
function answeredBefore(r: Pick<Tx, 'prepare'>, space: string, handle: string): number[] {
  return r
    .prepare(
      `SELECT json_extract(fields, '$.answeredMs') AS ms FROM finds WHERE space = ? AND kind = 'waits_for_you'
         AND state = 'closed' AND json_extract(fields, '$.handle') = ? AND ms IS NOT NULL ORDER BY ms`,
    )
    .all([space, handle])
    .map((x) => Number(x['ms']));
}
const usual = (all: readonly number[]): number | null =>
  all.length < LEAST_ANSWERS ? null : (all[Math.floor(all.length / 2)] ?? null);
