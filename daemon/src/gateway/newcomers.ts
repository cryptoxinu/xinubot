import type {
  CardRecord,
  DeviceKind,
  DevicesAnswer,
  Json,
  NoticeCard,
  RouteId,
  WhoseDevice,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { noticeThread } from '../engine/health.ts';
import type { Host } from '../host.ts';
import type { CallContext } from '../ports.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { type Device, type Devices, ENDED_BEFORE, LEDGER } from './devices.ts';
import { CALLED, isHeld, requireTheirs, sayFirst } from './held.ts';
import { PARTS } from '../parts.ts';
import { readMeta, writeMeta } from './meta.ts';
import { whatItDid } from './named.ts';
import { openFirst } from './open-thread.ts';
import type { Disowned } from './ports.ts';
import { ASIDE, type Changing, type Deed, wayOf } from './under-question.ts';
import { insideQuotes } from '../policy/outside-name.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
/** A notice of this module: it always names its device. */
type Notice = NoticeCard & Required<Pick<NoticeCard, 'device'>>;

export const ENROLLED = 'device_enrolled';
/** What was taken back when the owner said "This was not me". */
export const ENDED = 'device_ended';
/** For the device in question itself, when nobody is left who could say that it is the owner's: how it gets out. */
const UNANSWERED = 'device_unanswered';
/** As much of a name as a sentence on a card can take. */
const NAME_LENGTH = 60;
/** What a device says of itself stands on one line, and cannot end the quotation it stands in. */
export const quoted = (name: string): string =>
  `“${Array.from(insideQuotes(name.replace(/[\s\p{C}]+/gu, ' ')))
    .slice(0, NAME_LENGTH)
    .join('')
    .trim()}”`;

/** A tap that parts have still to do theirs of. `head`: the first line of its card. */
type Owed = Disowned & { parts: string[]; head: string; shownTo: string[] };
const NOT_YET = 'Not looked at yet: ';
const ownersNames = (parts: readonly string[]): string => parts.map((p) => PARTS[p] ?? p).join(', ');
/** What could not be looked at, on a line of its own that goes once it was. */
const notYet = (parts: readonly string[]): string[] =>
  parts.length === 0
    ? []
    : [`${NOT_YET}${ownersNames(parts)}. That is off now, and is looked at before it works again.`];

/**
 * Shows each new device to the owner: a notice for the devices that were there before it, with "This was not me" (R-333).
 * The notice names them, and nobody else gets it or answers it, least of all the new device about itself.
 */
export class Newcomers {
  readonly #h: () => Host;
  readonly #devices: Devices;

  constructor(o: { host: () => Host; devices: Devices }) {
    this.#h = o.host;
    this.#devices = o.devices;
  }

  /** In the transaction that lets the device in. `by`: the device that signed for it, or `host`. */
  arrived(t: Tx, { id, by, isNew }: { id: string; by: string; isNew: boolean }): void {
    this.#askAbout(t, { id, by, isNew });
    // Of one that is not asked about, or that was paired at Xinu Host, nobody has to say anything first.
    const isHeldUp = this.#isAsked(t, id) && this.#devices.find(t, id)?.letInBy != null;
    this.#vouch(t, { id, at: isHeldUp ? null : this.#h().clock.now(), by });
    this.#pass(t);
    this.#tellAlone(t);
  }

  #askAbout(t: Tx, { id, by, isNew }: { id: string; by: string; isNew: boolean }): void {
    const d = this.#devices.find(t, id);
    // An open question about this device stands, with those it was put to. A device that is let in once more by a
    // stranger's own helper would otherwise choose who is asked.
    if (d === null || this.#isAsked(t, id)) return;
    const others = t
      .prepare(
        "SELECT id, kind, is_owners FROM devices WHERE state = 'enrolled' AND id <> ? ORDER BY created_at, id",
      )
      .all([id]);
    // Only an app shows a card. One that the owner has still to answer for cannot answer for a device from Xinu Host.
    const apps = others.filter((o) => o['kind'] === 'phone' || o['kind'] === 'mac');
    if (!apps.some((o) => by !== 'host' || o['is_owners'] === 1)) return;
    forgetDeeds(t, id);
    this.#ask(t, {
      ...{ code: ENROLLED, text: wordsOf(d, this.#devices.find(t, by), isNew), actions: ['ack', 'not_me'] },
      device: { id, shownTo: others.map((o) => String(o['id'])), ...(by === 'host' ? {} : { letInBy: by }) },
    });
  }

  /** From this time on what the device says and signs is the owner's word. Null: from now on it is not. */
  #vouch(t: Tx, { id, at, by }: { id: string; at: number | null; by: string }): void {
    const waited = at !== null && isHeld(t, id);
    t.prepare('UPDATE devices SET vouched_at = ? WHERE id = ?').run([at, id]);
    if (waited) this.#devices.vouchedIn(t, id, by);
  }

  /**
   * What the app of this device has to know before it offers something: where the owner answers for the device itself,
   * and for which others it cannot say "It was me", each with the reason that a refusal would give (R-541). Of a question
   * that is not put to it a device hears nothing.
   */
  whatWaits(
    r: Reader,
    c: Pick<CallContext, 'deviceId' | 'kind'>,
  ): Pick<DevicesAnswer, 'sayFirst' | 'notByYou'> {
    const notByYou = this.#asked(r).flatMap((n) => {
      if (n.code !== ENROLLED || !n.device.shownTo.includes(c.deviceId)) return [];
      const why = this.#whyNot(r, n.device, c);
      return why === null ? [] : [{ deviceId: n.device.id, why }];
    });
    return {
      ...(isHeld(r, c.deviceId) ? { sayFirst: sayFirst(r, { id: c.deviceId, kind: c.kind }) } : {}),
      ...(notByYou.length === 0 ? {} : { notByYou }),
    };
  }

  /**
   * In the transaction that ends a device: nobody is asked about it any more. The question stays when the device ended
   * itself, or one did that is asked about too: a stranger could else go before the owner looks, and leave behind what it
   * had begun and let in. Where nobody is left to ask, the question about a device that is held up waits for the one that
   * comes next, and of any other nobody is asked.
   */
  left(t: Tx, { id, by }: { id: string; by: string }): void {
    // In an older copy neither the ledger nor Xinu Host says whose removal it was, so there the question stays as well.
    const isOver = ![id, LEDGER, ENDED_BEFORE].includes(by) && !this.#isAsked(t, by);
    this.#drop(
      t,
      (n) =>
        (isOver && n.device.id === id) ||
        (!isHeld(t, n.device.id) && !able(t).some((d) => n.device.shownTo.includes(d.id))),
    );
    this.#pass(t);
    this.#tellAlone(t);
  }

  /** Those that can answer and that the owner is not asked about themselves. */
  #settled(r: Reader): string[] {
    return able(r).flatMap((d) => (this.#isAsked(r, d.id) ? [] : [d.id]));
  }

  /**
   * The one rule of who says that a device is the owner's: why this one cannot, or null when it can. It decides over each
   * answer and over whom a question still goes to, so that no question stays with devices that are all refused (R-541).
   */
  #whyNot(r: Reader, about: Notice['device'], c: Pick<CallContext, 'deviceId' | 'kind'>): string | null {
    // A command line can take a device's rights away. That it was the owner is said on an app.
    if (c.kind === 'cli') return 'Say on a phone or a Mac that this was you';
    const others = this.#settled(r).filter((id) => id !== c.deviceId);
    // Two that gave each other a key are both asked about. Where no other is left, either of them answers.
    if (isHeld(r, c.deviceId) || (others.length > 0 && this.#isAsked(r, c.deviceId)))
      return sayFirst(r, { id: c.deviceId, kind: c.kind });
    // Whoever holds this device could let in another one with it, and answer for everybody.
    if (about.letInBy === c.deviceId && about.shownTo.some((id) => others.includes(id)))
      return 'It came in through this device, so say on another one that this was you';
    return null;
  }

  /** Whether one of those that are asked can still answer. A card that only tells something needs one that can read it. */
  #hasAsker(r: Reader, n: Notice): boolean {
    return able(r).some(
      (d) =>
        n.device.shownTo.includes(d.id) &&
        (n.code !== ENROLLED || this.#whyNot(r, n.device, { deviceId: d.id, kind: d.kind }) === null),
    );
  }

  /** What nobody is left to answer goes to the owner's other devices, or later to the one that comes next (R-541). */
  #pass(t: Tx): void {
    const passed = (n: Notice): Notice | null => {
      if (this.#hasAsker(t, n)) return null;
      // One that has paired again with its key is still the one that the owner is asked about.
      const about = this.#devices.find(t, n.device.id)?.signPub;
      const more = able(t).flatMap((d) =>
        d.signPub === about || n.device.shownTo.includes(d.id) ? [] : [d.id],
      );
      return more.length === 0
        ? null
        : { ...n, device: { ...n.device, shownTo: [...n.device.shownTo, ...more] } };
    };
    for (const { id, notice } of openNotices(t, [ENROLLED, ENDED])) {
      const body = passed(notice);
      if (body !== null) t.updateCard(id, { body });
    }
    const owed = this.#owed(t);
    if (owed.some((n) => n.code !== UNANSWERED && passed(n) !== null))
      this.#owe(
        t,
        owed.map((n) => (n.code === UNANSWERED ? n : (passed(n) ?? n))),
      );
  }

  /**
   * Those that the owner is asked about while nobody is left to answer. What they sign counts for nothing, so each of
   * them has to know why, and the way out (R-541).
   */
  unanswered(r: Reader): { id: string; name: string }[] {
    const answered = this.#asked(r).filter((n) => n.code === ENROLLED && this.#hasAsker(r, n));
    return held(r)
      .filter((d) => !answered.some((n) => n.device.id === d.id))
      .map(({ id, name }) => ({ id, name }));
  }

  /** An app in question says so itself for as long as no other can. A command line reads it when it is refused. */
  #tellAlone(t: Tx): void {
    const alone = this.unanswered(t).map((d) => d.id);
    const isOver = (n: Notice): boolean => !alone.includes(n.device.id);
    const cards = openNotices(t, [UNANSWERED]);
    for (const { id, notice } of cards) if (isOver(notice)) t.updateCard(id, { state: 'superseded' });
    const owed = this.#owed(t);
    const stays = owed.filter((n) => n.code !== UNANSWERED || !isOver(n));
    if (stays.length < owed.length) this.#owe(t, stays);
    const told = [...cards.map((c) => c.notice), ...stays.filter((n) => n.code === UNANSWERED)];
    for (const { id, kind } of held(t)) {
      if (kind === 'cli' || !alone.includes(id) || told.some((n) => n.device.id === id)) continue;
      this.#ask(t, {
        ...{ code: UNANSWERED, text: `${sayFirst(t, { id, kind })}.`, actions: [] },
        device: { id, shownTo: [id] },
      });
    }
  }

  /**
   * In the request that removes a device, before it goes: what the owner says about others that they are still asked
   * about. The last one that could answer does not remove itself without a word, or what it let in could never sign.
   * Whoever removes another one is not held up: that phone may be stolen.
   */
  beforeItGoes(
    t: Tx,
    id: string,
    c: Pick<CallContext, 'deviceId' | 'kind'>,
    about: readonly WhoseDevice[],
  ): void {
    for (const a of about) this.#say(t, a, c);
    if (id !== c.deviceId || !able(t).some((d) => d.id === id) || able(t).length > 1) return;
    const open = held(t).filter((d) => !about.some((a) => a.deviceId === d.id));
    const [first] = open;
    if (first === undefined) return;
    const which =
      open.length === 1 ? quoted(first.name) : `each of ${open.map((d) => quoted(d.name)).join(', ')}`;
    throw new XinuError(
      'conflict',
      `First say whether ${which} is yours. Open “Needs you” on this ${CALLED[c.kind]}`,
      { reason: 'whose_first', devices: open.map(({ id, name }) => ({ id, name })) },
    );
  }

  /** The same answers as on the card. */
  #say(t: Tx, { deviceId, is }: WhoseDevice, c: Pick<CallContext, 'deviceId' | 'kind'>): void {
    const isIt = (n: Notice): boolean =>
      n.code === ENROLLED && n.device.id === deviceId && n.device.shownTo.includes(c.deviceId);
    const card = openNotices(t).find((o) => isIt(o.notice));
    const n = card?.notice ?? this.#owed(t).find(isIt);
    if (n === undefined) throw new XinuError('conflict', 'nobody asks here whose this device is any more');
    if (is === 'later') return;
    if (is === 'not_me') return this.#isNotTheirs(t, { cardId: card?.id, device: n.device }, c);
    this.vouches(t, n.device, c);
    if (card !== undefined) t.updateCard(card.id, { state: 'resolved', resolvedBy: c.deviceId });
    this.#theirs(t, deviceId, c.deviceId);
    // Only now: with a question that is no card yet, the list of what the device did goes too.
    this.#drop(t, (o) => o.code === ENROLLED && o.device.id === deviceId);
  }

  #drop(t: Tx, isOver: (n: Notice) => boolean): void {
    const owed = this.#owed(t);
    for (const n of [...openNotices(t).map((c) => c.notice), ...owed])
      if (isOver(n)) forgetDeeds(t, n.device.id);
    for (const { id, notice } of openNotices(t))
      if (isOver(notice)) t.updateCard(id, { state: 'superseded' });
    if (owed.some(isOver))
      this.#owe(
        t,
        owed.filter((n) => !isOver(n)),
      );
  }

  /** Whether the owner has not answered yet whether this device is theirs. */
  #isAsked(r: Reader, id: string): boolean {
    return this.#asked(r).some((n) => n.code === ENROLLED && n.device.id === id);
  }

  /** Throws when this route waits until the owner has said that the device is theirs (R-530). */
  mayCall(r: Reader, route: RouteId, d: { id: string; kind: DeviceKind }): void {
    if (['refused', 'kept'].includes(wayOf(route) ?? '')) requireTheirs(r, d);
  }

  /** Notes what a device does while it is asked about, in the transaction in which it does it. */
  did(t: Tx, deviceId: string, { route, what }: Deed): void {
    // Also one that was paired at Xinu Host: nothing holds it up, but "This was not me" says what it did as well.
    if (!this.#isAsked(t, deviceId)) return;
    t.prepare(
      `INSERT INTO device_deeds (device_id, route, what, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (device_id, route, what) DO NOTHING`,
    ).run([deviceId, route, what, this.#h().clock.now()]);
  }

  /** The owner has said that this device is theirs: its word counts, and nobody has to know what it did before. */
  isTheirs(t: Tx, card: CardRecord): void {
    if (card.kind !== 'notice' || card.body.device === undefined) return;
    this.#theirs(t, card.body.device.id, card.resolvedBy ?? 'owner');
  }

  #theirs(t: Tx, id: string, by: string): void {
    // Its keys no longer wait aside.
    for (const { route, what } of deedsOf(t, [id]))
      if (route === 'POST /secrets/{name}' && what.startsWith(ASIDE))
        this.#h().optional('keptSecret')?.kept(t, what.slice(ASIDE.length));
    forgetDeeds(t, id);
    this.#vouch(t, { id, at: this.#h().clock.now(), by });
    this.#pass(t);
    this.#tellAlone(t);
  }

  /** Throws unless an OK of this device settles the notice for all the others that are asked. */
  vouches(r: Reader, about: Notice['device'], c: Pick<CallContext, 'deviceId' | 'kind'>): void {
    const why = this.#whyNot(r, about, c);
    if (why !== null) throw new XinuError('policy_blocked', why, { reason: 'not_yours_yet' });
  }

  /**
   * Throws when a device that the owner is still asked about would end another one than itself and those that came in
   * through it, or an approval key of one: a program is quicker than a person.
   */
  mayEnd(r: Reader, by: Pick<CallContext, 'deviceId' | 'kind'>, id: string): void {
    if (id === by.deviceId || !isHeld(r, by.deviceId)) return;
    const about = this.#asked(r).find((n) => n.code === ENROLLED && n.device.id === by.deviceId);
    if (!cameThrough(r, by.deviceId, about?.device.shownTo ?? []).includes(id))
      requireTheirs(r, { id: by.deviceId, kind: by.kind });
  }

  /**
   * "This was not me": in the transaction of the tap the device ends, with every one that came in through it since. A
   * stranger could else let in a second device before the owner looks, and stay. What they began ends with them, and a
   * card says what that was.
   */
  notMe(t: Tx, card: CardRecord, c: Pick<CallContext, 'deviceId' | 'kind'>): 'stays' {
    const device = card.kind === 'notice' ? card.body.device : undefined;
    if (device === undefined) throw new XinuError('invalid_argument', 'the card is about no device');
    this.#isNotTheirs(t, { cardId: card.id, device }, c);
    return 'stays';
  }

  #isNotTheirs(
    t: Tx,
    { cardId, device }: { cardId: string | undefined; device: Notice['device'] },
    c: Pick<CallContext, 'deviceId' | 'kind'>,
  ): void {
    this.mayEnd(t, c, device.id);
    // First, so that the card says who answered it, and not only that its device is gone.
    if (cardId !== undefined) t.updateCard(cardId, { state: 'resolved', resolvedBy: c.deviceId });
    this.#takeBack(t, {
      strangers: cameThrough(t, device.id, device.shownTo),
      shownTo: device.shownTo,
      by: c.deviceId,
    });
  }

  /**
   * The same tap in a copy of the database that is older than it, from its line in the ledger (R-541): `devices` are all
   * that ended by it, the one it was about first. A repeat changes nothing.
   */
  notMeAgain(t: Tx, devices: readonly string[]): void {
    const strangers = devices.filter((id) => this.#devices.find(t, id)?.disowned === false);
    const [first] = strangers;
    if (first === undefined) return;
    const about = this.#asked(t).find((n) => n.code === ENROLLED && n.device.id === first);
    this.#takeBack(t, { strangers, shownTo: about?.device.shownTo ?? [], by: LEDGER });
    this.#pass(t);
  }

  #takeBack(
    t: Tx,
    { strangers, shownTo, by }: { strangers: readonly string[]; shownTo: readonly string[]; by: string },
  ): void {
    const [id = ''] = strangers;
    const deeds = deedsOf(t, strangers);
    const name = this.#devices.find(t, id)?.name ?? '';
    const gone = this.#devices.disownIn(t, strangers, by, deeds);
    const taken = [
      ...gone.lines,
      ...whatItDid(t, gone, this.#h().store.ownerState({ after: 0 })),
      ...notYet(gone.owes),
    ];
    strangers.forEach((s) => forgetDeeds(t, s));
    // Of one that had gone before, the question still stood.
    this.#drop(t, (n) => n.code === ENROLLED && strangers.includes(n.device.id));
    const others =
      strangers.length === 1
        ? ''
        : ` So ${strangers.length === 2 ? 'is one device' : `are ${strangers.length - 1} devices`} that came in through it.`;
    // After a restore none of them is there, and the next one that is paired reads it.
    const readers = shownTo.filter((s) => by === LEDGER || this.#devices.find(t, s)?.revoked === false);
    const head = `${quoted(name)} is out.${others}`;
    if (gone.owes.length > 0) {
      const { devices, runs } = gone;
      const more: Owed = { ...{ devices, runs, by, deeds }, parts: gone.owes, head, shownTo: readers };
      this.#oweTakingBack(t, [...this.#owedTakingBack(t), more]);
    }
    if (taken.length > 0 && (by === LEDGER || readers.length > 0))
      this.#tellEnded(t, head, taken, id, readers);
  }

  #tellEnded(t: Tx, head: string, lines: readonly string[], id: string, shownTo: string[]): void {
    this.#ask(t, {
      ...{ code: ENDED, text: [head, ...lines].join('\n'), actions: ['ack'] },
      device: { id, shownTo },
    });
  }

  /**
   * At a start, before any part works: whichever was missing when the owner said "This was not me" does its own now, and
   * the card says what that was (R-665). One that fails has it still to do, and the card goes on saying so.
   */
  payTakingBack(t: Tx): void {
    const all = this.#owedTakingBack(t);
    if (all.length === 0) return;
    const there = this.#devices.takers();
    const left = all.flatMap((o) => {
      const lines: string[] = [];
      const done = o.parts.filter((part) => {
        if (!there.includes(part)) return false;
        try {
          lines.push(...t.savepoint(() => this.#devices.takeBackBy(t, part, o)));
          return true;
        } catch (e) {
          this.#h().log.error('gateway.take_back', e, { module: part });
          return false;
        }
      });
      const parts = o.parts.filter((part) => !done.includes(part));
      if (done.length > 0) this.#complete(t, o, { lines, done, parts });
      return parts.length === 0 ? [] : [{ ...o, parts }];
    });
    this.#oweTakingBack(t, left);
  }

  /** On the card of the tap while it stands. One that the owner has put away stays so, and what was found gets its own. */
  #complete(t: Tx, o: Owed, now: { lines: string[]; done: string[]; parts: string[] }): void {
    const [id = ''] = o.devices;
    const found =
      now.lines.length > 0
        ? now.lines
        : [`Looked at since, with nothing to take back: ${ownersNames(now.done)}.`];
    const isIt = (n: Notice): boolean => n.code === ENDED && n.device.id === id;
    const whole = (n: Notice): Notice => {
      const was = n.text.split('\n').filter((l) => !l.startsWith(NOT_YET));
      return { ...n, text: [...was, ...found, ...notYet(now.parts)].join('\n') };
    };
    const card = openNotices(t, [ENDED]).findLast((c) => isIt(c.notice));
    if (card !== undefined) return void t.updateCard(card.id, { body: whole(card.notice) });
    const owed = this.#owed(t);
    if (owed.some(isIt))
      return this.#owe(
        t,
        owed.map((n) => (isIt(n) ? whole(n) : n)),
      );
    const readers = o.shownTo.filter((s) => o.by === LEDGER || this.#devices.find(t, s)?.revoked === false);
    if (now.lines.length > 0 && (o.by === LEDGER || readers.length > 0))
      this.#tellEnded(t, o.head, [...now.lines, ...notYet(now.parts)], id, readers);
  }

  #owedTakingBack(r: Reader): Owed[] {
    return readMeta<Json[]>(r, 'take_back_owed', []) as unknown as Owed[];
  }
  #oweTakingBack(t: Tx, all: readonly Owed[]): void {
    if (all.length === 0) return void t.prepare("DELETE FROM meta WHERE key = 'take_back_owed'").run();
    writeMeta(t, 'take_back_owed', all as unknown as Json, this.#h().clock.now());
  }

  /** What was taken back, told in other words: on each card, also one that has its answer, and on what is still owed. */
  retell(t: Tx, line: (was: string) => string): string[] {
    const again = (n: Notice): Notice => ({ ...n, text: n.text.split('\n').map(line).join('\n') });
    const isOther = (n: Notice): boolean => n.code === ENDED && again(n).text !== n.text;
    const owed = this.#owed(t);
    if (owed.some(isOther))
      this.#owe(
        t,
        owed.map((n) => (n.code === ENDED ? again(n) : n)),
      );
    const cards = notices(t, [ENDED]).filter((c) => isOther(c.notice));
    for (const { id, notice } of cards) t.updateCard(id, { body: again(notice) });
    return cards.map((c) => c.id);
  }

  /** While the daemon serves: what could not be shown before there was a thread is shown in the first one. */
  open(): () => void {
    const { store, log } = this.#h();
    const show = (): void => {
      try {
        if (store.readTx((r) => this.#owed(r).length > 0)) store.tx((t) => this.#show(t));
      } catch (e) {
        log.error('gateway.newcomers', e);
      }
    };
    show();
    return store.onCommit((events) => {
      if (events.some((e) => e.type === 'thread.created')) show();
    });
  }

  /** The owner has to find it, so where there is no talk yet the first one opens with it. */
  #ask(t: Tx, body: Notice): void {
    if (!put(t, body) && !(openFirst(t, this.#h()) && put(t, body))) this.#owe(t, [...this.#owed(t), body]);
  }

  #show(t: Tx): void {
    this.#owe(
      t,
      this.#owed(t).filter((n) => !put(t, n)),
    );
  }

  /** What is on a card that waits for its answer, and what is still to be put on one. */
  #asked(r: Reader): Notice[] {
    return [...openNotices(r).map((c) => c.notice), ...this.#owed(r)];
  }

  #owed(r: Reader): Notice[] {
    return readMeta<Json[]>(r, 'device_notices', []) as unknown as Notice[];
  }
  #owe(t: Tx, notices: Notice[]): void {
    writeMeta(t, 'device_notices', notices as unknown as Json, this.#h().clock.now());
  }
}

function wordsOf(d: Device, by: Device | null, isNew: boolean): string {
  const what = isNew ? 'can now use Xinu Bot' : 'was let in once more, with new keys';
  const where = by === null ? 'It was paired at Xinu Host.' : `${quoted(by.name)} let it in.`;
  return `${quoted(d.name)} ${what}. ${where} If that was not you, say so here, and it is out at once.`;
}

/** False when there is no thread that every device sees. */
function put(t: Tx, body: Notice): boolean {
  const threadId = noticeThread(t);
  if (threadId === null) return false;
  const labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
  t.putCard({ kind: 'notice', threadId, createdBy: 'engine', labels, body });
  return true;
}

const notices = (r: Reader, codes: readonly string[]): { id: string; state: string; notice: Notice }[] =>
  r
    .prepare(
      `SELECT id, state, body FROM cards WHERE kind = 'notice'
         AND json_extract(body, '$.code') IN (SELECT value FROM json_each(?)) ORDER BY id`,
    )
    .all([JSON.stringify(codes)])
    .map((row) => ({
      ...{ id: String(row['id']), state: String(row['state']) },
      notice: JSON.parse(String(row['body'])) as Notice,
    }));
const openNotices = (r: Reader, codes = [ENROLLED]): { id: string; notice: Notice }[] =>
  notices(r, codes).filter((c) => c.state === 'open');

/** Whose yes counts, oldest first. Which of them says it about another device: `#whyNot`. */
const able = (r: Reader): { id: string; kind: DeviceKind; signPub: string }[] =>
  r
    .prepare(
      `SELECT id, kind, sign_pub FROM devices
       WHERE state = 'enrolled' AND is_owners = 1 AND kind IN ('phone', 'mac') ORDER BY created_at, id`,
    )
    .all()
    .map((d) => ({ id: String(d['id']), kind: d['kind'] as DeviceKind, signPub: String(d['sign_pub']) }));

/** Those that are paired and that the owner has still to answer for, oldest first. */
const held = (r: Reader): { id: string; name: string; kind: DeviceKind }[] =>
  r
    .prepare(
      `SELECT id, name, kind FROM devices
       WHERE state = 'enrolled' AND is_owners = 0 AND kind IN ('phone', 'mac', 'cli') ORDER BY created_at, id`,
    )
    .all()
    .map((d) => ({ id: String(d['id']), name: String(d['name']), kind: d['kind'] as DeviceKind }));

/** A device and all that came in through it, but for those that were there before it. */
const cameThrough = (r: Reader, id: string, before: readonly string[]): string[] =>
  r
    .prepare(
      `WITH RECURSIVE strangers (id) AS (
         SELECT ?1 UNION
         SELECT d.id FROM devices d JOIN strangers s ON d.let_in_by = s.id
         WHERE d.id NOT IN (SELECT value FROM json_each(?2)))
       SELECT id FROM strangers`,
    )
    .all([id, JSON.stringify(before)])
    .map((s) => String(s['id']));

const deedsOf = (r: Reader, devices: readonly string[]): Deed[] =>
  r
    .prepare(
      'SELECT route, what FROM device_deeds WHERE device_id IN (SELECT value FROM json_each(?)) ORDER BY n',
    )
    .all([JSON.stringify(devices)])
    .map((d) => ({ route: String(d['route']) as Changing, what: String(d['what']) }));
const forgetDeeds = (t: Tx, deviceId: string): void =>
  void t.prepare('DELETE FROM device_deeds WHERE device_id = ?').run([deviceId]);
