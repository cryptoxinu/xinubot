import type {
  ErrorCode,
  HouseActAnswer,
  HouseActOutcome,
  HouseCandidatePatch,
  HouseChanged,
  HouseGroupPatch,
  HousePairAnswer,
  HousePart,
  HousePartPatch,
  HouseRoomPatch,
  HouseView,
  PartId,
} from '@xinu/proto';
import type { Described, HouseEvent, PairProof, Paired } from '@xinu/proto/house';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import { noticeThread } from '../engine/health.ts';
import type { NewId } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { type Cause, Acts, type Started, type Target } from './acts.ts';
import { type Adopted, adopt, forget, roomNamed, setReach } from './adopting.ts';
import { houseCard } from './cards.ts';
import { HeardThings } from './heard.ts';
import { Keeper } from './keeper.ts';
import { HouseFaultError } from './links.ts';
import { type Ability, type Value, isAct, isOn, shownText } from './model.ts';
import { MAX_ALIAS, asWords } from './names.ts';
import type { HostSide } from './ports.ts';
import {
  hasDevices,
  readGroups,
  readHouse,
  readLinks,
  readNames,
  readPart,
  readParts,
  readRooms,
  shownPart,
} from './rows.ts';
import { changed, changedPart, isUsable } from './values.ts';
import * as words from './words.ts';

export const SEARCH_MS = 30_000;
const FIND_MS = 5_000;
/** The program gives a device 90 seconds, and says itself how it ended. */
const PAIR_MS = 95_000;
const HEARD_MS = 10_000;
const READ_MS = 6_000;
const REMOVE_MS = 12_000;
/** A part that cannot tell is read when a screen opens and what is known of it is older than this (rule 21). */
const OLD_MS = 60_000;
/** Two networks at most are called home (R-464). */
const MOST_MARKS = 2;

export interface HouseOptions {
  host: HostSide;
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  newId: NewId;
  /** Called in the transaction in which a room came, went or changed: `home/house/rooms.json` follows. */
  onRooms?: (t: Tx) => void;
}

/** The house as the rest of `xinud` knows it. */
export class House {
  readonly acts: Acts;
  readonly keeper: Keeper;
  readonly #o: HouseOptions;
  readonly #heard: HeardThings;
  /** Parts that are being read, so that two open screens ask a device once. */
  readonly #reading = new Set<string>();

  constructor(o: HouseOptions) {
    this.#o = o;
    const { clock, log, store } = o;
    this.#heard = new HeardThings(clock);
    this.acts = new Acts({
      ...{ clock, log, store },
      send: async (m) => this.keeper.client.ask('act', m, m.deadlineMs + 200),
    });
    this.keeper = new Keeper({
      ...{ host: o.host, clock, log },
      marks: () => store().readTx((r) => readHouse(r)?.marks ?? []),
      hasDevices: () => store().readTx(hasDevices),
      onUp: (all) => store().tx((t) => this.#described(t, all)),
      onEvent: (e) => store().tx((t) => this.#event(t, e)),
      onDown: (why) => store().tx((t) => this.#down(t, why)),
      onOther: () => store().tx((t) => changed(t, {})),
    });
  }

  async begin(): Promise<void> {
    this.#o.store().tx((t) => this.acts.recover(t));
    await this.keeper.begin();
  }
  end = (): Promise<void> => {
    this.#o.store().tx((t) => this.acts.dropAll(t));
    return this.keeper.end();
  };

  // What the program tells.

  #described(t: Tx, all: Described): void {
    for (const p of all.paired) this.#adopted(t, p);
    const known = new Set(all.reach.map((r) => String(r.device)));
    for (const r of all.reach) setReach(t, r.device, r.state, r.since);
    // What the program does not hold cannot be reached: its part of the keys is gone.
    const now = this.#o.clock.now();
    for (const p of readParts(t)) if (!known.has(p.device)) setReach(t, p.device, 'no_answer', now);
    for (const s of all.states) this.acts.told(t, s);
    changed(t, {});
  }

  #event(t: Tx, e: HouseEvent): void {
    if (e.event === 'state') this.acts.told(t, e.state, e.by);
    else if (e.event === 'reach') {
      const { device, state, since } = e.reach;
      if (setReach(t, device, state, since)) changedPart(t, ...partsOf(t, device));
    } else if (e.event === 'paired') this.#adopted(t, e.paired);
    else if (e.event === 'candidate') {
      if (this.#heard.took(t, e.candidate, e.gone === true)) changed(t, { candidates: [e.candidate.key] });
    } else if (JSON.stringify(this.#heard.counted) !== JSON.stringify(e.heard)) {
      this.#heard.counted = e.heard;
      changed(t, {});
    }
  }

  #adopted(t: Tx, p: Paired): Adopted {
    const rooms = readRooms(t).length;
    const adopted = adopt(t, p, { now: this.#o.clock.now(), newId: this.#o.newId });
    this.acts.forget(t, adopted.gone);
    if (readRooms(t).length !== rooms) this.#o.onRooms?.(t);
    if (adopted.added.length > 0 || adopted.gone.length > 0) changed(t, { links: [p.link.id] });
    return adopted;
  }

  #down(t: Tx, why: 'away' | 'lost'): void {
    this.acts.dropAll(t);
    if (why === 'lost') return;
    this.#heard.clear();
    const now = this.#o.clock.now();
    for (const id of new Set(readParts(t).map((p) => p.device))) setReach(t, id, 'away', now);
    changed(t, {});
  }

  // Where it is.

  /** The network that the server is in is his home from now on. From L92j on only his signature gets here (rule 2). */
  confirm(t: Tx, mark: string): void {
    const now = this.#o.clock.now();
    const marks = [mark, ...(readHouse(t)?.marks ?? []).filter((m) => m !== mark)].slice(0, MOST_MARKS);
    t.prepare(
      `INSERT INTO house (id, name, marks, created_at) VALUES (1, 'Home', ?1, ?2)
       ON CONFLICT (id) DO UPDATE SET marks = excluded.marks`,
    ).run([JSON.stringify(marks), now]);
    changed(t, {});
    queueMicrotask(() => void this.keeper.settle());
  }

  // What a screen shows.

  view(r: Reader): HouseView {
    const rows = readParts(r);
    const parts = rows.map(shownPart);
    const candidates = this.#heard.list(r);
    const on = parts.filter((p) => isOn(p.state)).length;
    const { hubs, speakers } = this.#heard.counted;
    return {
      ...{ asOf: this.#o.clock.now(), place: this.keeper.place, parts, candidates },
      line: this.#line(parts, on, candidates.length),
      ...{ rooms: readRooms(r), groups: readGroups(r), links: readLinks(r), names: readNames(r) },
      counts: {
        ...{ on, candidates: candidates.length, hubs, speakers },
        noAnswer: parts.filter((p) => p.reach === 'no_answer').length,
      },
    };
  }
  #line(parts: readonly HousePart[], on: number, candidates: number): string {
    const isAway = this.keeper.place === 'away';
    if (parts.length === 0) {
      if (isAway) return words.NEVER_HOME;
      return candidates === 0 ? words.NOTHING_YET : words.heard(candidates);
    }
    if (isAway) return words.NOT_HOME;
    return this.keeper.place === 'unknown' || this.keeper.isReconnecting
      ? words.RECONNECTING
      : words.sentence(parts, on);
  }

  /** Rule 21: for a screen that opens, and for no other reason. */
  refresh(r: Reader): void {
    if (this.keeper.reach !== 'here') return;
    const before = this.#o.clock.now() - OLD_MS;
    for (const p of readParts(r)) {
      if (p.tells || p.reach === 'away' || this.#reading.has(p.id)) continue;
      if (p.state.length > 0 && p.state.every((s) => s.at > before)) continue;
      void this.read(p.id).catch(() => undefined);
    }
  }

  /** Asks one part once what it is. */
  async read(part: string): Promise<HousePart> {
    const { store } = this.#o;
    if (store().readTx((r) => readPart(r, part)) === null)
      throw new XinuError('not_found', 'no such part in the house');
    this.keeper.needHome();
    this.#reading.add(part);
    try {
      const { states } = await this.keeper.client.ask('read', { part }, READ_MS);
      return store().tx((t) => {
        for (const s of states) if (isUsable(s)) this.acts.told(t, s);
        const row = readPart(t, part);
        if (row === null) throw new XinuError('not_found', 'no such part in the house');
        return shownPart(row);
      });
    } finally {
      this.#reading.delete(part);
    }
  }

  // What is done.

  start(t: Tx, targets: readonly Target[], cause: Cause, tTap?: number): Started {
    const { reach } = this.keeper;
    return this.acts.start(t, targets, { cause, reach, ...(tTap === undefined ? {} : { tTap }) });
  }
  /** Waits until each is confirmed or given up. */
  async ended(s: Started): Promise<HouseActOutcome[]> {
    const ended = await Promise.all(s.rows.map((r) => this.acts.ended(r.id)));
    return [...s.outcomes, ...ended.flatMap((o) => o ?? [])];
  }
  answerOf(outcomes: HouseActOutcome[]): HouseActAnswer {
    const [first] = outcomes;
    if (first === undefined || outcomes.some((o) => o.result === 'confirmed')) return { outcomes };
    const away: ErrorCode = this.keeper.place === 'here' ? 'house_away' : 'house_not_home';
    const codes = { refused: 'house_refused', no_answer: 'house_no_answer', away } as const;
    const code = first.result === 'confirmed' ? away : codes[first.result];
    return { outcomes, code, ...(first.words === undefined ? {} : { words: first.words }) };
  }

  /** What an act on a group or a scene is, for each of its parts. */
  targetsOf(r: Reader, group: string, ability?: Ability, value?: Value): Target[] {
    const g = readGroups(r).find((x) => x.id === group);
    if (g === undefined) throw new XinuError('invalid_argument', 'no such group in the house');
    if (g.kind === 'scene')
      return g.members.flatMap(({ part, set = [] }) =>
        set.map((s) => ({ part, ability: s.ability, value: s.value })),
      );
    if (ability === undefined || value === undefined)
      throw new XinuError('invalid_argument', 'a group is put to a value');
    const targets = g.members.flatMap(({ part }) => {
      const p = readPart(r, part);
      const can = p?.abilities.includes(ability) === true && isAct(ability, value, p.limits);
      return can ? [{ part, ability, value }] : [];
    });
    if (targets.length === 0) throw new XinuError('invalid_argument', 'nothing in this group can do that');
    return targets;
  }

  // Finding, adding, removing.

  async find(): Promise<number> {
    this.keeper.needHome();
    const until = this.keeper.search(SEARCH_MS);
    await this.keeper.using((c) => c.ask('find', { seconds: SEARCH_MS / 1000 }, FIND_MS));
    return until;
  }

  /** The code goes to the program and stands nowhere else (rule 10). */
  async pair(proof: PairProof, candidate?: string): Promise<HousePairAnswer> {
    this.keeper.needHome();
    try {
      return await this.keeper.using(async (c) => {
        if (candidate !== undefined) await this.#heard.until(candidate, HEARD_MS);
        const about = candidate === undefined ? {} : { candidate };
        const paired = await c.ask('pair', { ...about, proof }, PAIR_MS);
        const all = await c.ask('describe', {}, FIND_MS);
        return this.#o.store().tx((t) => this.#added(t, paired, all));
      });
    } catch (e) {
      const why = e instanceof HouseFaultError ? e.why : undefined;
      if (!(e instanceof XinuError)) throw e;
      const state =
        why === undefined && e.code === 'house_no_answer' ? ('no_answer' as const) : words.pairingOf(why);
      return { state, words: words.PAIRING[state] };
    }
  }

  #added(t: Tx, paired: Paired, all: Described): HousePairAnswer {
    const { added, link } = this.#adopted(t, paired);
    this.#described(t, all);
    const rooms = readRooms(t);
    const [first] = added;
    const isOneRoom = added.every((p) => p.room === first?.room);
    const room = isOneRoom ? rooms.find((r) => r.id === first?.room)?.name : undefined;
    const names = added.map((p) => p.name);
    const what =
      link.kind === 'fabric' ? words.added(names, room ?? null) : words.handedOver(link.name, added.length);
    const line = paired.unknownMaker ? `${what} ${words.UNKNOWN_MAKER}` : what;
    const threadId = noticeThread(t, ['personal']);
    if (threadId !== null) {
      const { body, labels } = houseCard(t, { line, parts: added.map((p) => p.id) });
      t.putCard({ kind: 'house', threadId, createdBy: 'engine', labels, body });
    }
    return { state: 'added', words: line };
  }

  /** Takes our controller off a device, or off a bridge with all that is behind it (rule 14). */
  async leave(ref: string): Promise<{ answered: boolean }> {
    const { isLink, bridge } = this.#o.store().readTx((r) => {
      const row = r.prepare('SELECT link_id FROM house_devices WHERE id = ?').get([ref]);
      const links = readLinks(r);
      const own = links.find((l) => l.id === ref);
      if (row === undefined && own === undefined)
        throw new XinuError('not_found', 'no such device in the house');
      return { isLink: own !== undefined, bridge: links.find((l) => l.id === row?.['link_id']) };
    });
    if (!isLink && bridge?.kind === 'bridge') throw new XinuError('conflict', words.behind(bridge.name));
    this.keeper.needHome();
    try {
      return await this.keeper.using((c) => c.ask('unpair', { ref }, REMOVE_MS));
    } catch (e) {
      // It holds no such thing, so there is nothing left to take off.
      if (e instanceof HouseFaultError && e.why === 'not_known') return { answered: true };
      if (e instanceof XinuError && e.code === 'house_no_answer') return { answered: false };
      throw e;
    }
  }
  /** The rows of what was left. */
  forget(t: Tx, ref: string): string[] {
    const { devices, parts } = forget(t, ref);
    this.acts.forget(t, parts);
    changed(t, { parts: parts });
    queueMicrotask(() => void this.keeper.settle());
    return devices;
  }

  /** "Remove the house" (rule 34): off every device, and then nothing of it is left here. */
  async removeAll(): Promise<{ unanswered: number }> {
    const links = this.#o.store().readTx(readLinks);
    let unanswered = 0;
    for (const l of links) if (!(await this.leave(l.id)).answered) unanswered += 1;
    this.#heard.clear();
    this.#o.store().tx((t) => {
      for (const l of links) this.forget(t, l.id);
      for (const table of ['house_groups', 'house_rooms', 'house_names', 'house_seen', 'house'])
        t.prepare(`DELETE FROM ${table}`).run([]);
      this.#o.onRooms?.(t);
      changed(t, {});
    });
    await this.keeper.settle();
    return { unanswered };
  }

  // What the owner says of it.

  patchPart(t: Tx, id: string, p: Omit<HousePartPatch, 'clientOpId'>): HousePart {
    const row = readPart(t, id);
    if (row === null) throw new XinuError('not_found', 'no such part in the house');
    if (p.heats === false && row.limits.heats === true)
      throw new XinuError('house_refused', 'the way back needs a signature');
    const set = (column: string, value: string | number | null): void => {
      t.prepare(`UPDATE house_parts SET ${column} = ? WHERE id = ?`).run([value, id]);
    };
    if (p.name !== undefined) {
      set('name', nameOf(p.name));
      set('name_by', 'owner');
    }
    if (p.runs !== undefined) set('runs', p.runs === '' ? null : p.runs);
    if (p.leaveAlone !== undefined) set('leave_alone', p.leaveAlone ? 1 : 0);
    if (p.order !== undefined) set('ord', p.order);
    if (p.heats === true) {
      set('limits', JSON.stringify({ ...row.limits, heats: true }));
      set('class_floor', 'guarded');
    }
    if (p.room !== undefined || p.newRoom !== undefined) this.#move(t, row.device, p);
    changedPart(t, id);
    return shownPart(readPart(t, id) ?? row);
  }
  #move(t: Tx, device: string, { room, newRoom }: Pick<HousePartPatch, 'room' | 'newRoom'>): void {
    const o = { now: this.#o.clock.now(), newId: this.#o.newId };
    const id = newRoom === undefined ? (room ?? null) : roomNamed(t, nameOf(newRoom), o).id;
    if (id !== null && !readRooms(t).some((r) => r.id === id))
      throw new XinuError('invalid_argument', 'no such room in the house');
    t.prepare('UPDATE house_devices SET room_id = ? WHERE id = ?').run([id, device]);
    changed(t, { parts: partsOf(t, device), ...(id === null ? {} : { rooms: [id] }) });
    if (newRoom !== undefined) this.#o.onRooms?.(t);
  }

  patchRoom(t: Tx, id: string, p: Omit<HouseRoomPatch, 'clientOpId'>): void {
    const rooms = readRooms(t);
    if (!rooms.some((r) => r.id === id)) throw new XinuError('not_found', 'no such room in the house');
    if (p.name !== undefined) {
      const name = nameOf(p.name);
      if (rooms.some((r) => r.id !== id && asWords(r.name) === asWords(name)))
        throw new XinuError('conflict', 'another room has this name');
      t.prepare('UPDATE house_rooms SET name = ? WHERE id = ?').run([name, id]);
    }
    if (p.order !== undefined) t.prepare('UPDATE house_rooms SET ord = ? WHERE id = ?').run([p.order, id]);
    this.#o.onRooms?.(t);
    changed(t, { rooms: [id] });
  }

  group(t: Tx, name: string, members: readonly string[]): string {
    this.#hasAll(t, members);
    const said = nameOf(name);
    const there = readGroups(t).find((g) => asWords(g.name) === asWords(said));
    const id = there?.id ?? this.#o.newId('grp');
    t.prepare(
      `INSERT INTO house_groups (id, name, kind, members, created_at) VALUES (?1, ?2, 'group', ?3, ?4)
       ON CONFLICT (id) DO UPDATE SET members = excluded.members, kind = 'group'`,
    ).run([id, said, JSON.stringify(members.map((part) => ({ part }))), this.#o.clock.now()]);
    changed(t, { groups: [id] });
    return id;
  }
  patchGroup(t: Tx, id: string, p: Omit<HouseGroupPatch, 'clientOpId'>): void {
    const g = readGroups(t).find((x) => x.id === id);
    if (g === undefined) throw new XinuError('not_found', 'no such group in the house');
    if (p.members !== undefined) {
      this.#hasAll(
        t,
        p.members.map((m) => m.part),
      );
      for (const { part, set = [] } of p.members) {
        const row = readPart(t, part);
        if (
          !set.every(
            (s) => row?.abilities.includes(s.ability) === true && isAct(s.ability, s.value, row.limits),
          )
        )
          throw new XinuError('invalid_argument', 'a part takes no such value');
      }
      t.prepare('UPDATE house_groups SET members = ? WHERE id = ?').run([JSON.stringify(p.members), id]);
    }
    if (p.name !== undefined)
      t.prepare('UPDATE house_groups SET name = ? WHERE id = ?').run([nameOf(p.name), id]);
    changed(t, { groups: [id] });
  }
  #hasAll(t: Tx, parts: readonly string[]): void {
    const all = new Set<string>(readParts(t).map((p) => p.id));
    if (parts.length === 0 || !parts.every((p) => all.has(p)))
      throw new XinuError('invalid_argument', 'no such part in the house');
  }

  /** What he called a part, so that the same words never ask again (R-470). */
  alias(t: Tx, said: string, part: string): void {
    const alias = asWords(said);
    if (alias === '' || alias.length > MAX_ALIAS) return;
    t.prepare(
      `INSERT INTO house_names (alias, part_id, group_id, uses, created_at) VALUES (?1, ?2, NULL, 1, ?3)
       ON CONFLICT (alias) DO UPDATE SET part_id = excluded.part_id, group_id = NULL, uses = uses + 1`,
    ).run([alias, part, this.#o.clock.now()]);
    changedPart(t, part);
  }

  patchCandidate(t: Tx, key: string, { notMine }: Omit<HouseCandidatePatch, 'clientOpId'>): void {
    this.#heard.notMine(t, key, notMine);
    changed(t, { candidates: [key] } satisfies HouseChanged);
  }
}

const partsOf = (r: Reader, device: string): PartId[] =>
  r
    .prepare('SELECT id FROM house_parts WHERE device_id = ? ORDER BY id')
    .all([device])
    .map((row) => String(row['id']));

function nameOf(given: string): string {
  const name = shownText(given);
  if (name === '') throw new XinuError('invalid_argument', 'a name has at least one letter');
  return name;
}
