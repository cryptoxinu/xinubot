import type { HouseElsewhere, HousePart } from '@xinu/proto';
import type { Described, HouseEvent, PairProof, Paired, Reach } from '@xinu/proto/house';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { NewId } from '../../ids.ts';
import type { Logger } from '../../log.ts';
import type { SignedHome } from '../../nodes/ports.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { Acts, Far } from '../acts.ts';
import { type Adopted, adopt, forget, setReach } from '../adopting.ts';
import { HeardThings } from '../heard.ts';
import type { PairEnd } from '../house.ts';
import { Keeper } from '../keeper.ts';
import { type HouseClient, HouseFaultError } from '../links.ts';
import { lostOf } from '../lost.ts';
import type { HostSide, Seen } from '../ports.ts';
import { type PartRow, hasDevices, readLinks, readParts, readRooms } from '../rows.ts';
import { sentence } from '../sentence.ts';
import { type Doing, type Unfinished, begin, finish, readUnfinished } from '../unfinished.ts';
import { changed } from '../values.ts';
import * as words from '../words.ts';
import * as far from './words.ts';

const SEARCH_MS = 30_000;
const FIND_MS = 5_000;
const PAIR_MS = 95_000;
const HEARD_MS = 10_000;
const REMOVE_MS = 12_000;

export interface FarOptions {
  /** The id of the Mac in it. */
  id: string;
  host: HostSide & { readonly seen: Seen };
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  newId: NewId;
  acts: Acts;
  /** What the owner has signed for that Mac now. */
  signed: (r: Reader) => SignedHome | null;
  notice: (t: Tx, line: string, parts: string[]) => void;
  /** Something that a screen shows is another now. Without a part: more than one of them. */
  say: (...parts: (string | null)[]) => void;
  onRooms: (t: Tx) => void;
  onAdded: (t: Tx) => void;
  /** Its things can be reached, or can no more. */
  onPlaced: () => void;
  /** The program there has said what it holds. */
  onUp: () => void;
  /** This part has said something, or can be reached. */
  onWord: (part: string) => void;
}

/**
 * A house of the owner in which another Mac of theirs stands (L92g). The same program runs there as at home, and the same
 * rows, acts and cards are used for its things. What it says is believed of the things of that house alone.
 */
export class FarHouse {
  readonly id: string;
  readonly keeper: Keeper;
  readonly #o: FarOptions;
  readonly #heard: HeardThings;
  readonly #atWork = new Set<number>();
  #finishing: Promise<void> = Promise.resolve();

  constructor(o: FarOptions) {
    this.#o = o;
    this.id = o.id;
    this.#heard = new HeardThings(o.clock);
    const { store } = o;
    this.keeper = new Keeper({
      ...{ host: o.host, clock: o.clock, log: o.log },
      marks: () => store().readTx((r) => [this.#o.signed(r)?.mark ?? []].flat()),
      hasHome: () => store().readTx((r) => this.#o.signed(r) !== null),
      // The questions about a new home are for the network of the server alone.
      onSeen: () => undefined,
      hasDevices: () =>
        store().readTx((r) => hasDevices(r, '', this.id) || readUnfinished(r, this.id).length > 0),
      onUp: (all) => {
        store().tx((t) => this.#described(t, all));
        if (
          store()
            .readTx(this.#left)
            .some((d) => d.kind === 'remove')
        )
          this.#finishing = this.#finishing.then(() => this.#finish());
        // The keeper has the program for the acts right after this.
        queueMicrotask(o.onUp);
      },
      onEvent: (e) => store().tx((t) => this.#event(t, e)),
      onDown: (why) => store().tx((t) => this.#down(t, why)),
      onMoved: () => void this.#heard.clear(),
      onOther: () => {
        o.say(null);
        o.onPlaced();
      },
    });
  }

  begin = (): Promise<void> => this.keeper.begin();
  end = (): Promise<void> => this.keeper.end();

  #parts = (r: Reader): PartRow[] => readParts(r).filter((p) => p.home === this.id);
  /** Null: the device is none of this house, whatever is said of it. */
  #partsOf(r: Reader, device: string): string[] | null {
    const isHere = r
      .prepare(
        'SELECT 1 AS n FROM house_devices d JOIN house_links l ON l.id = d.link_id WHERE d.id = ? AND l.home = ?',
      )
      .get([device, this.id]);
    if (isHere === undefined) return null;
    return r
      .prepare('SELECT id FROM house_parts WHERE device_id = ? ORDER BY id')
      .all([device])
      .map((row) => String(row['id']));
  }
  #isHere = (r: Reader, part: string): boolean =>
    r
      .prepare(
        `SELECT 1 AS n FROM house_parts p JOIN house_devices d ON d.id = p.device_id JOIN house_links l ON l.id = d.link_id
         WHERE p.id = ? AND l.home = ?`,
      )
      .get([part, this.id]) !== undefined;

  // What the program there tells.

  #described(t: Tx, all: Described): void {
    const added = all.paired.flatMap((p) => this.#adopted(t, p)?.added ?? []);
    const known = new Set(all.reach.map((r) => String(r.device)));
    for (const reach of all.reach) this.#reached(t, reach);
    const now = this.#o.clock.now();
    for (const p of this.#parts(t)) if (!known.has(p.device)) setReach(t, p.device, 'no_answer', now);
    const { acts } = this.#o;
    for (const s of all.states) {
      if (!this.#isHere(t, s.part)) continue;
      if (s.isOld) acts.kept(t, s);
      else if (!acts.isAsked(s.part, s.ability)) acts.told(t, s);
    }
    this.#settleAdds(t, added, all.isUnread !== true);
    this.#o.say(null);
    this.#o.onPlaced();
  }
  #reached(t: Tx, { device, state, since, isAwaited }: Reach): boolean {
    const parts = this.#partsOf(t, device);
    if (parts === null) return false;
    const { acts } = this.#o;
    const isOther = acts.awaits(parts, isAwaited === true);
    if (isAwaited === true || state === 'no_answer' || state === 'away') acts.fallSilent(parts, since);
    else acts.areBack(parts);
    if (!setReach(t, device, state, since) && !isOther) return false;
    this.#o.say(...parts);
    for (const part of parts) this.#o.onWord(part);
    return true;
  }
  /** Null: it spoke of a thing of another house, and nothing of that was taken. */
  #adopted(t: Tx, p: Paired): Adopted | null {
    const { clock, newId, acts, onRooms } = this.#o;
    const rooms = readRooms(t).length;
    let adopted: Adopted;
    try {
      adopted = t.savepoint(() => adopt(t, p, { now: clock.now(), newId, home: this.id }));
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      this.#o.log().error('house.far_refused', e);
      return null;
    }
    acts.forget(t, adopted.gone);
    if (readRooms(t).length !== rooms) onRooms(t);
    if (adopted.added.length > 0 || adopted.gone.length > 0) changed(t, { links: [p.link.id] });
    return adopted;
  }
  #event(t: Tx, e: HouseEvent): void {
    if (e.event === 'state') {
      if (!this.#isHere(t, e.state.part)) return;
      this.#o.acts.told(t, e.state, e.by);
      this.#o.onWord(e.state.part);
    } else if (e.event === 'reach') {
      if (this.#reached(t, e.reach)) this.#o.onPlaced();
    } else if (e.event === 'paired') this.#settleAdds(t, this.#adopted(t, e.paired)?.added ?? [], false);
    else if (e.event === 'candidate') {
      if (this.#heard.took(t, e.candidate, e.gone === true)) this.#o.say(null);
    } else if (e.event === 'heard' && JSON.stringify(this.#heard.counted) !== JSON.stringify(e.heard)) {
      this.#heard.counted = e.heard;
      this.#o.say(null);
    }
  }
  #down(t: Tx, why: 'away' | 'lost'): void {
    const { acts, clock, say } = this.#o;
    const [parts, now] = [this.#parts(t), clock.now()];
    acts.dropHome(t, why, this.id);
    acts.fallSilent(
      parts.map((p) => p.id),
      now,
    );
    say(null);
    if (why === 'lost') return;
    this.#heard.clear();
    for (const id of new Set(parts.map((p) => p.device))) setReach(t, id, 'away', now);
  }

  // How it stands.

  nameIn = (r: Reader): string =>
    String(
      r.prepare('SELECT name FROM house_homes WHERE id = ?').get([this.id])?.['name'] ?? 'Another house',
    );
  far(r: Reader): Far {
    const [signed, name, { reach }] = [this.#o.signed(r), this.nameIn(r), this.keeper];
    if (signed === null) return { reach: 'away', words: far.mayNot(name) };
    if (reach === 'away')
      return {
        reach,
        words: this.#o.host.seen === null ? far.macIsAway(name) : far.macIsElsewhere(name),
      };
    if (reach === 'unsure') return { reach, words: far.notKnownYet(name) };
    return { reach, words: far.reconnecting(name) };
  }
  lostOf = (row: PartRow): Pick<HousePart, 'reach' | 'since'> | undefined =>
    lostOf(row, { keeper: this.keeper, acts: this.#o.acts });

  /** `parts`: those of this house, as they are shown. */
  view(r: Reader, parts: readonly HousePart[]): HouseElsewhere {
    const [name, at] = [this.nameIn(r), this.far(r)];
    const { place, lastHere, isReconnecting } = this.keeper;
    const isSigned = this.#o.signed(r) !== null;
    const n = this.candidates(r).length;
    const line =
      !isSigned || place !== 'here' || isReconnecting
        ? at.words
        : parts.length > 0
          ? sentence(parts)
          : n > 0
            ? far.heardThere(name, n)
            : far.nothingThere(name);
    return {
      ...{ id: this.id, name, place: isSigned ? place : 'unknown', line },
      ...(place === 'here' || lastHere === null ? {} : { since: lastHere }),
    };
  }
  candidates = (r: Reader) => this.#heard.list(r).map((c) => ({ ...c, home: this.id }));

  // Finding, adding, removing.

  /** Throws, with the sentence for the owner, unless that Mac is in that house now. */
  #needThere(): void {
    const at = this.#o.store().readTx((r) => this.far(r));
    if (at.reach === 'away' || at.reach === 'unsure') throw new XinuError('house_away', at.words);
  }
  async find(): Promise<number> {
    this.#needThere();
    const until = this.keeper.search(SEARCH_MS);
    try {
      await this.keeper.using((c) => c.ask('find', { seconds: SEARCH_MS / 1000 }, FIND_MS));
    } catch (e) {
      if (e instanceof HouseFaultError && e.why === 'not_permitted')
        throw new XinuError('permission_missing', far.NOT_ALLOWED_THERE);
      throw e;
    }
    return until;
  }

  /** As at home: the code goes to the program there and stands nowhere else (rule 10). */
  async pair(proof: PairProof, candidate?: string): Promise<PairEnd> {
    this.#needThere();
    const { store } = this.#o;
    let asked: number | undefined;
    try {
      return await this.keeper.using(async (c) => {
        await this.#finishing;
        if (candidate !== undefined) await this.#heard.until(candidate, HEARD_MS);
        const id = this.#begins('add');
        asked = id;
        const paired = await c.ask(
          'pair',
          { ...(candidate === undefined ? {} : { candidate }), proof },
          PAIR_MS,
        );
        const all = await c.ask('describe', {}, FIND_MS);
        return store().tx((t) => {
          finish(t, id);
          return this.#added(t, paired, all);
        });
      });
    } catch (e) {
      const why = e instanceof HouseFaultError ? e.why : undefined;
      if (asked !== undefined && why === undefined) {
        this.#o.log().error('house.broke_off', e);
        this.#atWork.delete(asked);
        void this.keeper.again();
        if (!(e instanceof XinuError)) throw e;
        return { state: 'failed', words: words.WHY_FAILED.broke_off, why: 'broke_off' };
      }
      if (asked !== undefined) {
        const id = asked;
        store().tx((t) => finish(t, id));
      }
      if (!(e instanceof XinuError)) throw e;
      if (why === 'full' || why === 'still_listed')
        return { state: 'failed', words: words.WHY_FAILED[why], why };
      const state = words.pairingOf(why);
      return { state, words: words.PAIRING[state] };
    } finally {
      if (asked !== undefined) this.#atWork.delete(asked);
    }
  }
  #added(t: Tx, paired: Paired, all: Described): PairEnd {
    const adopted = this.#adopted(t, paired);
    if (adopted === null) return { state: 'failed', words: words.PAIRING.failed };
    this.#described(t, all);
    const { added, link } = adopted;
    const rooms = new Set(added.map((p) => p.room));
    const [first] = added;
    const room = rooms.size === 1 ? readRooms(t).find((x) => x.id === first?.room)?.name : undefined;
    const line = [
      link.kind === 'fabric'
        ? words.added(
            added.map((p) => p.name),
            room ?? null,
          )
        : words.handedOver(words.label(link.name), added.length),
      ...(paired.unknownMaker ? [words.UNKNOWN_MAKER] : []),
    ].join(' ');
    this.#o.notice(
      t,
      line,
      added.map((p) => p.id),
    );
    this.#o.onAdded(t);
    return { state: 'added', words: line };
  }

  async leave(ref: string): Promise<{ answered: boolean }> {
    this.#needThere();
    const id = this.#begins('remove', ref);
    try {
      return await this.keeper.using(async (c) => {
        await this.#finishing;
        return this.#takenOff(c, ref);
      });
    } catch (e) {
      this.#o.log().error('house.broke_off', e);
      this.#atWork.delete(id);
      void this.keeper.again();
      if (!(e instanceof XinuError)) throw e;
      throw new XinuError('house_no_answer', words.REMOVING_BROKE_OFF);
    } finally {
      this.#atWork.delete(id);
    }
  }
  async #takenOff(c: HouseClient, ref: string): Promise<{ answered: boolean }> {
    const isLast = !this.#o.store().readTx((r) => hasDevices(r, ref, this.id));
    try {
      return await c.ask('unpair', { ref, ...(isLast ? { last: true as const } : {}) }, REMOVE_MS);
    } catch (e) {
      if (e instanceof HouseFaultError && e.why === 'not_known') return { answered: true };
      throw e;
    }
  }

  // What broke off.

  #begins(kind: Doing, ref: string | null = null): number {
    const id = this.#o.store().tx((t) => begin(t, kind, this.#o.clock.now(), ref, this.id));
    this.#atWork.add(id);
    return id;
  }
  #left = (r: Reader): Unfinished[] => readUnfinished(r, this.id).filter((d) => !this.#atWork.has(d.id));
  #settleAdds(t: Tx, added: readonly PartRow[], isWhole: boolean): void {
    const adds = this.#left(t).filter((d) => d.kind === 'add');
    if (adds.length === 0 || (added.length === 0 && !isWhole)) return;
    for (const d of adds) finish(t, d.id);
    this.#o.notice(
      t,
      added.length > 0 ? words.ADDED_AFTER_ALL : words.NOT_ADDED_AFTER_ALL,
      added.map((p) => p.id),
    );
    if (added.length > 0) this.#o.onAdded(t);
  }
  async #finish(): Promise<void> {
    const { store, log, acts } = this.#o;
    for (const d of store().readTx(this.#left)) {
      const { ref } = d;
      if (d.kind !== 'remove' || ref === null) continue;
      try {
        await this.keeper.using(async (c) => {
          const { answered } = await this.#takenOff(c, ref);
          store().tx((t) => {
            const own = this.#parts(t).find((p) => p.device === ref)?.name;
            const name = own ?? readLinks(t).find((l) => l.id === ref)?.name;
            const { parts, rooms } = forget(t, ref);
            acts.forget(t, parts);
            if (rooms.length > 0) this.#o.onRooms(t);
            changed(t, { parts, ...(rooms.length === 0 ? {} : { rooms }) });
            finish(t, d.id);
            if (name !== undefined) this.#o.notice(t, words.removedAfterAll(name, answered), []);
          });
        });
      } catch (e) {
        log().error('house.unfinished', e, { kind: d.kind });
      }
    }
  }
}

/** Its Mac is none of the owner's any more: all that is known of that house goes, in this transaction. */
export function dropHome(t: Tx, id: string, { acts, onRooms }: Pick<FarOptions, 'acts' | 'onRooms'>): void {
  const gone: string[] = [];
  for (const l of readLinks(t)) if (l.home === id) gone.push(...forget(t, l.id).parts);
  acts.forget(t, gone);
  t.prepare('DELETE FROM house_rooms WHERE home = ?').run([id]);
  t.prepare('DELETE FROM house_doing WHERE home = ?').run([id]);
  // What a phone said of it and what waited for it go with the row.
  t.prepare('DELETE FROM house_homes WHERE id = ?').run([id]);
  onRooms(t);
  changed(t, { parts: gone });
}
