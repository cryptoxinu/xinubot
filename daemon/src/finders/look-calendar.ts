import { SPACES } from '../bots/names.ts';
import type { Account } from '../connections/types.ts';
import type { CalendarConnector, CalendarEvent } from '../connectors/calendar/index.ts';
import { freeIn, localIn, timedAt } from '../connectors/calendar/time.ts';
import { type MailConnector, WasStopped, needsOwner, ownOf } from '../connectors/mail/index.ts';
import { isKnown, sourceRef } from '../connectors/shared/handles.ts';
import { dayOf } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Reminders } from '../scheduler/reminders.ts';
import type { Store } from '../store/index.ts';
import { changed } from './changes.ts';
import { documents } from './ahead.ts';
import type { Finds } from './book.ts';
import {
  type Placed,
  birthdayOf,
  conflictsIn,
  domainOf,
  eventKey,
  isConflictLeft,
  isOpenInvitation,
  isToPrepare,
  meetingOf,
  othersIn,
} from './kinds/calendar.ts';
import { ownDomain, shownAs } from './kinds/read.ts';
import { IS_OPEN, findsWhere, openOf, subjectOf } from './rows.ts';
import type { Candidate, Find, Prepared } from './types.ts';
import { dayWords } from './words.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const AHEAD = 14 * DAY;
const HOLD_MS = 2 * HOUR;
/** So many people of one meeting the last mail is looked up for. */
const MOST_PEOPLE = 3;
const MOST_MEETINGS = 10;

export interface CalendarLookParts {
  clock: Clock;
  store: () => Store;
  log: () => Logger;
  finds: Finds;
  reminders?: () => Reminders | null;
  calendar: () => CalendarConnector | null;
  mail: () => MailConnector | null;
  /** The owner can turn all of this off while a look is on. */
  isOn: () => boolean;
}

/** Goes through the next two weeks of the owner's calendars, and keeps the hours that they asked to be kept. */
export class CalendarLook {
  readonly #p: CalendarLookParts;
  #busy: Promise<void> = Promise.resolve();
  constructor(p: CalendarLookParts) {
    this.#p = p;
  }

  run = async (): Promise<void> => {
    const calendar = this.#p.calendar();
    if (calendar === null) return;
    const { store, clock, finds } = this.#p;
    const now = clock.now();
    const zone = calendar.zone();
    const all: Placed[] = [];
    const accounts = SPACES.flatMap((space) => calendar.accounts(space).map((a) => ({ a, space })));
    let isWhole = accounts.length > 0;
    const complete = new Set<string>();
    for (const { a, space } of accounts)
      try {
        const look = await calendar.list(a, { start: now, end: now + AHEAD }, { whose: 'mine' });
        const whole = look.isWhole && look.failed.length === 0 && look.partly.length === 0;
        if (whole) complete.add(a.id);
        isWhole &&= whole;
        all.push(...look.events.map((e) => ({ e, space, isStrange: this.#isStrange(space, a, e) })));
      } catch (e) {
        isWhole = false;
        this.#failed(e, a);
      }
    const holds = this.#heldIds();
    const rest = all.filter(({ e }) => !holds.has(`${e.accountId}:${e.id}`));
    const found = [
      ...conflictsIn(rest, { now, zone }),
      ...rest.flatMap((x) => birthdayOf(x, { now, zone }) ?? []),
      ...(await this.#meetings(rest, { now, zone })),
    ];
    store().tx((t) => {
      if (!this.#p.isOn()) return;
      for (const { a, space } of accounts)
        if (complete.has(a.id))
          changed(t, finds, a.id, space, rest, {
            now,
            zone,
            complete: isWhole,
            busy: all,
            reminders: this.#p.reminders?.() ?? null,
          });
      for (const c of found) {
        const [there] = findsWhere(t, `space = ? AND subject = ? AND ${IS_OPEN}`, [c.space, subjectOf(c)]);
        if (there === undefined) finds.offer(t, c);
        else if (c.kind !== 'birthday') finds.renew(t, there, c);
      }
      // Whether something is gone only a whole look can say.
      if (isWhole)
        for (const space of SPACES) {
          for (const f of openOf(t, space, 'conflict'))
            if (!isConflictLeft(f, all)) finds.close(t, f, 'One of the two was moved or called off.');
          for (const f of openOf(t, space, 'meeting'))
            if (!all.some((x) => f.fields.events?.includes(eventKey(x)) === true && x.e.startUtc === f.clock))
              finds.drop(t, f);
        }
      this.#letGo(t, all);
    });
    await this.holds();
  };
  readonly #failed = (e: unknown, a: Account): void => {
    if (!(e instanceof WasStopped) && !needsOwner(e))
      this.#p.log().error('finders.calendar', e, { account: a.id });
  };

  /** Nobody hears of what a stranger puts into a calendar. It is a row until the owner has answered them. */
  #isStrange(space: string, a: Account, e: CalendarEvent): boolean {
    if (!isOpenInvitation(e)) return false;
    const host = e.organiser;
    if (host === undefined) return true;
    if (ownOf(a).some((own) => ownDomain(domainOf(own)) === domainOf(host))) return false;
    return !this.#p.store().readTx((r) => isKnown(r, space, host));
  }
  async #meetings(all: readonly Placed[], o: { now: number; zone: string }): Promise<Candidate[]> {
    const { store } = this.#p;
    const mail = this.#p.mail();
    const out: Candidate[] = [];
    for (const space of SPACES) {
      const accounts = (mail?.accounts(space) ?? []).filter((a) => a.state === 'ok' && !a.paused);
      const own = new Set(accounts.flatMap(ownOf).map(domainOf));
      const soon = all.filter((x) => x.space === space && isToPrepare(x.e, own, o)).slice(0, MOST_MEETINGS);
      for (const x of soon) {
        const others = othersIn(x.e);
        const isFirst = store().readTx((r) => !others.some((p) => isKnown(r, space, p.address)));
        const { lines, sources } = await this.#sheet(x, { ...o, mail, accounts });
        out.push(meetingOf(x, { ...o, lines, sources, isFirst }));
      }
    }
    return out;
  }
  /** What to know before it starts: who and where, the last mail with each, and what is open between them. */
  async #sheet(
    { e, space }: Placed,
    o: { now: number; zone: string; mail: MailConnector | null; accounts: readonly Account[] },
  ): Promise<{ lines: string[]; sources: string[] }> {
    const others = othersIn(e);
    const today = dayOf(o.now, o.zone).name;
    const names = others.slice(0, 6).map((x) => shownAs({ handle: x.address, name: x.name ?? null }));
    const lines = [
      `With ${names.join(', ')}${others.length > 6 ? ` and ${others.length - 6} more` : ''}`,
      ...(e.location === undefined ? [] : [`Where: ${e.location}`]),
    ];
    const sources: string[] = [];
    const mail = o.mail;
    const files: string[] = [];
    const threads = new Map<string, { date: number; subject: string }>();
    if (mail !== null)
      for (const { address, name } of others.slice(0, MOST_PEOPLE))
        for (const a of o.accounts)
          try {
            const heads = await mail.at(a, async (b, c) => [
              ...(await b.search(c, { from: address, after: dayOf(o.now - 180 * DAY, o.zone).name }, 3)),
              ...(await b.sentTo(c, address, o.now - 180 * DAY, 3)),
            ]);
            for (const h of heads) {
              if (h.away || h.draft || h.authenticated === 'fail') continue;
              const handle = address.toLowerCase();
              if (
                h.sent
                  ? ![...h.to, ...h.cc].some((p) => p.handle.value.toLowerCase() === handle)
                  : h.from?.handle.value.toLowerCase() !== handle
              )
                continue;
              const { subject } = mail.summary(a, h);
              const ref = sourceRef(a.id, h.threadId);
              if ((threads.get(ref)?.date ?? 0) < h.date)
                threads.set(ref, {
                  date: h.date,
                  subject:
                    shownAs({ handle: address, name: name ?? null }) +
                    ', ' +
                    dayWords(dayOf(h.date, o.zone).name, today) +
                    ': ' +
                    subject,
                });
              sources.push(ref);
              if (h.hasAttachment && h.date >= o.now - 30 * DAY && files.length < 3) {
                const meta = await mail.at(a, (b, c) => b.filed(c, h.id));
                files.push(...meta.attachments.slice(0, 3).map((x) => 'File: ' + x.name));
              }
            }
          } catch (error) {
            this.#failed(error, a);
          }
    for (const [index, thread] of [...threads.values()]
      .sort((a, b) => b.date - a.date)
      .slice(0, 3)
      .entries())
      lines.push((index === 0 ? 'Last contact: ' : 'Earlier: ') + thread.subject);
    const handles = new Set(others.map((x) => x.address.toLowerCase()));
    const open = this.#p
      .store()
      .readTx((r) =>
        (['promise', 'waits_for_you', 'no_answer'] as const).flatMap((kind) => openOf(r, space, kind)),
      );
    for (const f of open)
      if (handles.has(f.fields.handle ?? '')) {
        lines.push(`Open: ${f.title}`);
        sources.push(...f.labels.privateSources);
      }
    if (e.holdsFiles) lines.push('Attachments in the calendar invitation');
    lines.push(...files.slice(0, 3), ...this.#p.store().readTx((r) => documents(r, space, e.title)));
    return { lines, sources };
  }

  // -- The hours that the owner asked to be kept.

  readonly #heldIds = (): Set<string> =>
    new Set(
      this.#p
        .store()
        .readTx((r) => findsWhere(r, 'prepared LIKE \'%"hold"%\'', []))
        .flatMap((f) =>
          f.prepared.flatMap(({ hold }) =>
            hold?.id === undefined ? [] : [`${hold.accountId ?? ''}:${hold.id}`],
          ),
        ),
    );
  /** The two of them have a time now, so nothing is kept free for it any more. */
  #letGo(t: Parameters<Finds['setHold']>[0], all: readonly Placed[]): void {
    for (const f of findsWhere(t, 'prepared LIKE \'%"held"%\'', [])) {
      const { handle } = f.fields;
      const met =
        handle === undefined
          ? undefined
          : all.find(
              (x) =>
                x.space === f.space &&
                !x.isStrange &&
                x.e.status !== 'cancelled' &&
                othersIn(x.e).some((p) => p.address.toLowerCase() === handle),
            );
      if (met === undefined) continue;
      for (const { hold } of f.prepared)
        if (hold?.state === 'held') this.#p.finds.setHold(t, f.id, hold.key, { state: 'leaving' });
    }
  }
  /** Puts in what is wanted and takes out what is over, one after the other. */
  holds = (): Promise<void> => {
    this.#busy = this.#busy
      .then(() => this.#settle())
      .catch((e: unknown) => this.#p.log().error('finders.holds', e));
    return this.#busy;
  };
  async #settle(): Promise<void> {
    const calendar = this.#p.calendar();
    if (calendar === null) return;
    const { store, clock } = this.#p;
    for (const { f, p } of store().readTx((r) => this.#p.finds.holds(r, clock.now())))
      try {
        if (p.hold?.state === 'wanted') await this.#putIn(calendar, f, p);
        else await this.#takeOut(calendar, f, p);
      } catch (e) {
        // It is tried again at the next look.
        this.#p.log().error('finders.hold', e);
      }
  }
  async #putIn(calendar: CalendarConnector, f: Find, p: Prepared): Promise<void> {
    const { store, clock, finds } = this.#p;
    const key = p.hold?.key ?? '';
    const now = clock.now();
    const zone = calendar.zone();
    const set = (to: Parameters<Finds['setHold']>[3], text: string): void =>
      void store().tx((t) => finds.setHold(t, f.id, key, to, text));
    const [a] = calendar.accounts(f.space).filter((x) => x.state === 'ok' && !x.paused);
    const end = f.clock === null || f.clock <= now + DAY ? now + 3 * DAY : Math.min(f.clock, now + AHEAD);
    if (a === undefined) return set({ state: 'gone' }, 'No calendar could be written to');
    const choice = p.hold?.slot ?? f.fields.proposal;
    if (choice && choice.start <= now) return set({ state: 'gone' }, 'The proposed time has passed');
    const range = choice ?? { start: now + HOUR, end };
    const busy = [];
    for (const space of SPACES)
      for (const x of calendar.accounts(space)) {
        const got = await calendar.busy(x, range, { days: zone });
        // What was not read is not free.
        if (got.failed.length > 0 || got.partly.length > 0)
          throw new XinuError('provider_error', 'a calendar did not answer');
        busy.push(...got.busy);
      }
    const free = choice
      ? busy.some((x) => x.start < choice.end && x.end > choice.start)
        ? undefined
        : choice
      : freeIn(range, busy, { dayStart: '09:00', dayEnd: '18:00', zone, minMinutes: 120 }).find((x) => {
          const { dayOfWeek } = Temporal.PlainDate.from(dayOf(x.start, zone).name);
          return dayOfWeek < 6;
        });
    if (free === undefined)
      return set(
        { state: 'gone' },
        choice ? 'That time is no longer free' : 'I found no two free hours before then',
      );
    const { place, isOwn } = await calendar.at(a, async (b, c) => {
      const cal = await calendar.placeIn(a, b, c);
      const { audience } = await b.audience(c, cal);
      return { place: cal, isOwn: audience === 'own' };
    });
    // Whoever else can see that calendar reads no word of what it is for.
    const title = isOwn ? `Held: ${f.title}`.slice(0, 200) : 'Held time';
    const [start, until] = [timedAt(free.start, zone), timedAt(choice?.end ?? free.start + HOLD_MS, zone)];
    const draft = { title, start, end: until, attendees: [] };
    const { event } = await calendar.create(a, place.id, draft, key);
    const day = dayWords(dayOf(free.start, zone).name, dayOf(now, zone).name);
    const kept = { state: 'held' as const, accountId: a.id, id: event.id };
    set(
      kept,
      `${choice ? 'The time is' : 'Two hours are'} kept free on ${day} at ${localIn(free.start, zone).slice(11, 16)}`,
    );
  }
  /** Only as it was put in: what the owner has changed is theirs. */
  async #takeOut(calendar: CalendarConnector, f: Find, p: Prepared): Promise<void> {
    const { store, finds } = this.#p;
    const { key = '', accountId, id } = p.hold ?? {};
    const isGone = (): void => void store().tx((t) => finds.setHold(t, f.id, key, { state: 'gone' }));
    if (accountId === undefined || id === undefined) return isGone();
    const a = calendar.accounts(f.space).find((x) => x.id === accountId);
    if (a === undefined) return isGone();
    try {
      const { event, calendar: cal, whole } = await calendar.get(a, id);
      const choice = p.hold?.slot ?? f.fields.proposal;
      const isOurs =
        event.title.startsWith('Held') &&
        event.attendees.length === 0 &&
        (choice
          ? event.startUtc === choice.start && event.endUtc === choice.end
          : event.endUtc - event.startUtc === HOLD_MS);
      if (isOurs) await calendar.remove(a, cal.id, { id: whole.id, version: whole.version });
    } catch (e) {
      if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
    }
    isGone();
  }
}
