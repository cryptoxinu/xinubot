import type {
  HouseGroup,
  HouseGroupPatch,
  HouseMember,
  HousePartPatch,
  HouseRoomPatch,
  OwnerHouseChoice,
  OwnerSigned,
} from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NewId } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { nameRoom, roomNamed } from './adopting.ts';
import { classOf, hasChoice } from './classes.ts';
import { languageOf } from './commands.ts';
import { OWN, isHomeElsewhere } from './far/where.ts';
import { asWords } from './grammar.ts';
import {
  type Ability,
  type Kind,
  LIGHT,
  type Limits,
  TARGET_LIMITS,
  asActs,
  isAct,
  shownText,
  stateOf,
} from './model.ts';
import { MAX_ALIAS } from './names.ts';
import { OWNER, type PartRow, readGroups, readNames, readPart, readParts, readRooms } from './rows.ts';
import { movedBy, needsSignature } from './runs.ts';
import { changed, changedPart } from './values.ts';
import * as words from './words.ts';

export interface EditsOptions {
  clock: Clock;
  newId: NewId;
  /** Called in the transaction in which a room came, went or changed: `home/house/rooms.json` follows. */
  onRooms?: (t: Tx) => void;
}
/** What a change did beside what was asked: one line for the owner. */
export interface Edited {
  words?: string;
}

/** What a scene holds. What plays, what cleans and what heats is no part of how a room looks. */
const SCENE: ReadonlySet<Kind> = new Set<Kind>(['light', 'plug', 'switch', 'blind', 'fan']);
const SCENE_ABILITIES: readonly Ability[] = [...LIGHT, 'cover'];

/** What the owner says of his house: names, rooms, groups, scenes, and what a plug runs. */
export class Edits {
  readonly #o: EditsOptions;

  constructor(o: EditsOptions) {
    this.#o = o;
  }

  patchPart(t: Tx, id: string, p: Omit<HousePartPatch, 'clientOpId'>): Edited {
    const row = readPart(t, id);
    if (row === null) throw new XinuError('not_found', 'no such part in the house');
    if (p.heats === false && row.limits.heats === true)
      throw new XinuError('house_refused', 'the way back needs a signature');
    const set = (column: string, value: string | number | null): void => {
      t.prepare(`UPDATE house_parts SET ${column} = ? WHERE id = ?`).run([value, id]);
    };
    const said: string[] = [];
    if (p.name !== undefined) {
      const name = nameOf(p.name);
      set('name', name);
      set('name_by', 'owner');
      said.push(...this.#freed(t, name, { part: id }));
    }
    if (p.runs !== undefined) set('runs', p.runs === '' ? null : p.runs);
    if (p.notCalled !== undefined)
      t.prepare('DELETE FROM house_names WHERE alias = ? AND part_id = ?').run([bareOf(p.notCalled), id]);
    if (p.loudest !== undefined) {
      if (!row.abilities.includes('media')) throw new XinuError('invalid_argument', 'this makes no sound');
      row.limits = { ...row.limits, loudest: p.loudest };
      set('limits', JSON.stringify(row.limits));
    }
    if (p.choice !== undefined) {
      if (!hasChoice(row)) throw new XinuError('invalid_argument', 'this needs no choice');
      if (p.choice === 'ask' && row.choice === 'never') throw new XinuError('house_refused', WIDER);
      set('choice', p.choice);
      set('choice_body', null);
    }
    if (p.limits !== undefined) {
      const now = targetsBetween(row);
      if (p.limits.min < now.min || p.limits.max > now.max || p.limits.min >= p.limits.max)
        throw new XinuError('house_refused', WIDER);
      row.limits = { ...row.limits, ...p.limits };
      set('limits', JSON.stringify(row.limits));
    }
    if (p.leaveAlone !== undefined) set('leave_alone', p.leaveAlone ? 1 : 0);
    if (p.order !== undefined) set('ord', p.order);
    // The one place that both ways to say it pass, the app's and the bot's.
    const { unsaid } = row.limits;
    const moved = p.runs === undefined || unsaid === undefined ? undefined : movedBy(row.kind, p.runs);
    const heats =
      moved === undefined ? p.runs !== undefined && needsSignature(row.kind, p.runs) : moved === 'heats';
    const limits = { ...row.limits, ...(moved === undefined ? {} : { unsaid: moved === 'unclear' }) };
    if (moved !== undefined) set('limits', JSON.stringify(limits));
    if (moved === 'unclear' && p.runs !== '') said.push(words.isUnclear(p.name ?? row.name, p.runs ?? ''));
    if (moved === 'harmless' && unsaid === true && row.limits.heats !== true)
      said.push(words.isHarmless(p.name ?? row.name));
    if (p.heats === true || heats) {
      set('limits', JSON.stringify({ ...limits, heats: true }));
      set('class_floor', 'guarded');
      if (row.limits.heats !== true) said.push(words.guardedNow(p.name ?? row.name));
    }
    if (p.room !== undefined || p.newRoom !== undefined) said.push(...this.#move(t, row.device, p));
    changedPart(t, id);
    return edited(said);
  }
  /**
   * The owner lets bots and rules do more with one thing than before, by the name that they read (R-478): the words that they
   * signed stay with it, because whoever speaks with the thing looks at them each time.
   */
  choose(t: Tx, body: OwnerHouseChoice, signed: OwnerSigned): Edited {
    const row = readPart(t, body.part);
    if (row === null) throw new XinuError('not_found', 'no such part in the house');
    if (row.name !== body.name) throw new XinuError('conflict', 'this thing has another name now');
    const { choice, min, max } = body;
    if ((choice === undefined) === (min === undefined) || (min === undefined) !== (max === undefined))
      throw new XinuError('invalid_argument', 'one signature is for a choice or for limits');
    if (min !== undefined && max !== undefined) {
      targetsBetween(row);
      if (min >= max) throw new XinuError('invalid_argument', 'these are no limits');
      t.prepare('UPDATE house_parts SET limits = ?, choice_body = ? WHERE id = ?').run([
        ...[JSON.stringify({ ...row.limits, min, max }), JSON.stringify(signed), row.id],
      ]);
    } else {
      if (!hasChoice(row)) throw new XinuError('invalid_argument', 'this needs no choice');
      const isStanding = choice === 'always';
      t.prepare('UPDATE house_parts SET choice = ?, choice_body = ? WHERE id = ?').run([
        ...[choice ?? 'ask', isStanding ? JSON.stringify(signed) : null, row.id],
      ]);
    }
    changedPart(t, row.id);
    return min === undefined || max === undefined
      ? {}
      : { words: words.staysBetween(row.name, { min, max }) };
  }
  /** His signed word on one thing, by the name that he read: what it runs does not heat. The way back of `heats`. */
  doesNotHeat(t: Tx, id: string, name: string): void {
    const row = readPart(t, id);
    if (row === null) throw new XinuError('not_found', 'no such part in the house');
    if (row.name !== name) throw new XinuError('conflict', 'this thing has another name now');
    // What he once said it runs would say the opposite.
    const isOver = row.runs !== undefined && needsSignature(row.kind, row.runs);
    const runs = isOver ? null : (row.runs ?? null);
    // That it does not heat says nothing of a door.
    const unsaid = row.limits.unsaid === undefined ? undefined : movedBy(row.kind, runs ?? '') !== 'harmless';
    t.prepare('UPDATE house_parts SET limits = ?, class_floor = NULL, runs = ? WHERE id = ?').run([
      ...[JSON.stringify({ ...row.limits, heats: undefined, unsaid }), runs, id],
    ]);
    changedPart(t, id);
  }
  #move(t: Tx, device: string, { room, newRoom }: Pick<HousePartPatch, 'room' | 'newRoom'>): string[] {
    const home = homeOfDevice(t, device);
    const at = home === null ? {} : { home };
    const o = { now: this.#o.clock.now(), newId: this.#o.newId, by: OWNER, ...at };
    const id = newRoom === undefined ? (room ?? null) : roomNamed(t, nameOf(newRoom), o).id;
    // A thing at the lake stands in no room of another house.
    if (id !== null && !readRooms(t).some((r) => r.id === id && (r.home ?? null) === home))
      throw new XinuError('invalid_argument', 'no such room in the house');
    t.prepare('UPDATE house_devices SET room_id = ? WHERE id = ?').run([id, device]);
    const parts = readParts(t).flatMap((p) => (p.device === device ? [p.id] : []));
    changed(t, { parts, ...(id === null ? {} : { rooms: [id] }) });
    if (newRoom === undefined) return [];
    this.#o.onRooms?.(t);
    return this.#freed(t, newRoom, {});
  }

  patchRoom(t: Tx, id: string, p: Omit<HouseRoomPatch, 'clientOpId'>): Edited {
    const rooms = readRooms(t);
    const own = rooms.find((r) => r.id === id);
    if (own === undefined) throw new XinuError('not_found', 'no such room in the house');
    const said: string[] = [];
    if (p.name !== undefined) {
      const name = nameOf(p.name);
      if (rooms.some((r) => r.id !== id && r.home === own.home && asWords(r.name) === asWords(name)))
        throw new XinuError('conflict', 'another room has this name');
      nameRoom(t, id, name);
      said.push(...this.#freed(t, name, {}));
    }
    if (p.order !== undefined) t.prepare('UPDATE house_rooms SET ord = ? WHERE id = ?').run([p.order, id]);
    this.#o.onRooms?.(t);
    changed(t, { rooms: [id] });
    return edited(said);
  }

  group(t: Tx, name: string, members: readonly string[]): Edited & { id: string } {
    this.#hasAll(t, members);
    const there = readGroups(t).find((g) => bareOf(g.name) === bareOf(name));
    if (there?.kind === 'scene') throw new XinuError('conflict', 'a scene has this name');
    const id = there?.id ?? this.#o.newId('grp');
    return this.#putGroup(
      t,
      { id, name: nameOf(name), kind: 'group' },
      members.map((part) => ({ part })),
    );
  }

  /**
   * All that a scene of one house may be of, for a wish that says only which house. Undefined: there is one house, and it
   * is all of it.
   */
  partsToSave(r: Reader, home: string = OWN): string[] | undefined {
    if (home !== OWN && !isHomeElsewhere(r, home)) throw new XinuError('not_found', 'no such house');
    const all = readParts(r);
    if (home === OWN && all.every((p) => p.home === undefined)) return undefined;
    return all.filter((p) => (p.home ?? OWN) === home && !p.leaveAlone).map((p) => p.id);
  }

  /**
   * "Save this as a scene": the lights, plugs and blinds as they are now, all of them or the ones that are given. Each
   * house can have a scene of one name, and what a scene holds of another house stays.
   */
  saveScene(t: Tx, given: string, only?: readonly string[]): { group: HouseGroup | null; words: string } {
    if (only !== undefined) this.#hasAll(t, only);
    const name = nameOf(given);
    const same = (other: string): boolean => bareOf(other) === bareOf(name);
    const all = readParts(t);
    const homes = new Map(all.map((p): [string, string] => [p.id, p.home ?? OWN]));
    const here = only === undefined ? null : new Set(only.map((id) => homes.get(id)));
    const isHere = (home = OWN): boolean => here?.has(home) !== false;
    const isOfHere = (m: HouseMember): boolean => isHere(homes.get(m.part));
    const [group, ...others] = readGroups(t).filter(
      (g) => same(g.name) && (here === null || g.members.some(isOfHere)),
    );
    const taken = [
      ...(group?.kind === 'group' || others.some((g) => g.kind === 'group') ? ['a group'] : []),
      ...(readRooms(t).some((r) => isHere(r.home) && same(r.name)) ? ['a room'] : []),
      ...(all.some((p) => isHere(p.home) && same(p.name)) ? ['a thing in your house'] : []),
      ...(others.length > 0 ? ['a scene in each of two houses'] : []),
    ];
    if (taken[0] !== undefined) return { group: null, words: words.isTakenBy(name, taken[0]) };
    const members = all.flatMap((p) =>
      only?.includes(p.id) !== false && (only !== undefined || !p.leaveAlone) ? asItIs(p) : [],
    );
    if (members.length === 0) return { group: null, words: words.NOTHING_TO_SAVE };
    const elsewhere = group?.members.filter((m) => !isOfHere(m)) ?? [];
    const id = group?.id ?? this.#o.newId('grp');
    const { words: also } = this.#putGroup(t, { id, name, kind: 'scene' }, [...elsewhere, ...members]);
    const of = members.flatMap((m) => readPart(t, m.part) ?? []);
    const line = words.saved(name, of, group !== undefined);
    return { group: this.#groupOf(t, id), words: also === undefined ? line : `${line} ${also}` };
  }

  patchGroup(t: Tx, id: string, p: Omit<HouseGroupPatch, 'clientOpId'>): Edited {
    if (!readGroups(t).some((x) => x.id === id))
      throw new XinuError('not_found', 'no such group in the house');
    if (p.members !== undefined) {
      this.#hasAll(
        t,
        p.members.map((m) => m.part),
      );
      for (const { part, set = [] } of p.members) {
        const row = readPart(t, part);
        const can = set.every(
          (s) => row?.abilities.includes(s.ability) === true && isAct(s.ability, s.value, row.limits),
        );
        if (!can) throw new XinuError('invalid_argument', 'a part takes no such value');
      }
      t.prepare('UPDATE house_groups SET members = ? WHERE id = ?').run([JSON.stringify(p.members), id]);
    }
    const said: string[] = [];
    if (p.name !== undefined) {
      const name = nameOf(p.name);
      if (readGroups(t).some((g) => g.id !== id && bareOf(g.name) === bareOf(name)))
        throw new XinuError('conflict', 'another group has this name');
      t.prepare('UPDATE house_groups SET name = ? WHERE id = ?').run([name, id]);
      said.push(...this.#freed(t, name, { group: id }));
    }
    changed(t, { groups: [id] });
    return edited(said);
  }

  /** Forgets a scene or a group. Its things stay, and the names that were used for it mean nothing any more. */
  removeGroup(t: Tx, id: string): void {
    const { changes } = t.prepare('DELETE FROM house_groups WHERE id = ?').run([id]);
    if (Number(changes) === 0) throw new XinuError('not_found', 'no such group in the house');
    changed(t, { groups: [id] });
  }

  /** What he called a part, so that the same words never ask again (R-470). */
  alias(t: Tx, said: string, part: string): void {
    const alias = bareOf(said);
    if (alias === '' || alias.length > MAX_ALIAS) return;
    t.prepare(
      `INSERT INTO house_names (alias, part_id, group_id, uses, created_at) VALUES (?1, ?2, NULL, 1, ?3)
       ON CONFLICT (alias) DO UPDATE SET part_id = excluded.part_id, group_id = NULL, uses = uses + 1`,
    ).run([alias, part, this.#o.clock.now()]);
    changedPart(t, part);
  }

  /** A name that is given now means nothing else any more, whatever it once was used for. */
  #freed(t: Tx, name: string, now: { part?: string; group?: string }): string[] {
    const old = readNames(t).filter(
      (n) =>
        bareOf(n.alias) === bareOf(name) &&
        (n.part === undefined ? n.group !== now.group : n.part !== now.part),
    );
    for (const { alias } of old) t.prepare('DELETE FROM house_names WHERE alias = ?').run([alias]);
    const meant = old.flatMap(
      (n) => readPart(t, n.part ?? '')?.name ?? readGroups(t).find((g) => g.id === n.group)?.name ?? [],
    );
    return meant.length === 0 ? [] : [words.noLonger(nameOf(name), meant)];
  }

  #groupOf(r: Reader, id: string): HouseGroup {
    const g = readGroups(r).find((x) => x.id === id);
    if (g === undefined) throw new XinuError('not_found', 'no such group in the house');
    return g;
  }
  #putGroup(
    t: Tx,
    { id, name, kind }: Pick<HouseGroup, 'id' | 'name' | 'kind'>,
    members: readonly HouseMember[],
  ): Edited & { id: string } {
    t.prepare(
      `INSERT INTO house_groups (id, name, kind, members, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (id) DO UPDATE SET members = excluded.members, kind = excluded.kind`,
    ).run([id, name, kind, JSON.stringify(members), this.#o.clock.now()]);
    changed(t, { groups: [id] });
    return { id, ...edited(this.#freed(t, name, { group: id })) };
  }
  #hasAll(t: Tx, parts: readonly string[]): void {
    const all = new Set<string>(readParts(t).map((p) => p.id));
    if (parts.length === 0 || !parts.every((p) => all.has(p)))
      throw new XinuError('invalid_argument', 'no such part in the house');
  }
}

const WIDER = 'to allow more than before needs a signature';
/** Between which targets it is set without one. Only a thing that keeps a room warm or cool has such limits. */
export function targetsBetween({ kind, abilities, limits }: Pick<PartRow, 'kind' | 'abilities' | 'limits'>): {
  min: number;
  max: number;
} {
  if (kind !== 'thermostat' || !abilities.includes('target'))
    throw new XinuError('invalid_argument', 'this keeps no temperature');
  const { min = TARGET_LIMITS.min, max = TARGET_LIMITS.max }: Limits = limits;
  return { min, max };
}

const edited = (said: readonly string[]): Edited => (said.length === 0 ? {} : { words: said.join(' ') });

/** A part of a scene, with its light last. Null values, guarded acts and what does not answer are not in it. */
function asItIs(p: PartRow): HouseMember[] {
  if (!SCENE.has(p.kind) || p.class === 'guarded' || p.reach !== 'ok') return [];
  const isOff = stateOf(p.state, 'power')?.value === 'off';
  const abilities = isOff ? (['power'] as const) : SCENE_ABILITIES.toSorted((a, b) => rank(a) - rank(b));
  const set = abilities.flatMap((ability) => {
    const state = stateOf(p.state, ability);
    if (state === undefined || state.source === 'assumed') return [];
    // The level of a fan is its switch.
    if (p.kind === 'fan' && ability === 'power' && !isOff && p.abilities.includes('level')) return [];
    return asActs(ability, state.value).flatMap((value) =>
      isAct(ability, value, p.limits) && classOf(p.kind, ability, value, p.limits) === 'open'
        ? [{ ability, value }]
        : [],
    );
  });
  return set.length === 0 ? [] : [{ part: p.id, set }];
}
const rank = (a: Ability): number => (a === 'power' ? 2 : a === 'level' ? 1 : 0);

const ARTICLES = languageOf('en').g.articles;
/** A name as it is looked for: "the desk lamp" and "Desk lamp" are one. */
function bareOf(name: string): string {
  const list = asWords(name).split(' ');
  while (list.length > 1 && ARTICLES.includes(list[0] ?? '')) list.shift();
  return list.join(' ');
}
function nameOf(given: string): string {
  const name = shownText(given);
  if (name === '') throw new XinuError('invalid_argument', 'a name has at least one letter');
  return name;
}
/** The house elsewhere in which a device stands. Null: that of the server, or one of a maker's account. */
const homeOfDevice = (r: Reader, device: string): string | null => {
  const row = r
    .prepare('SELECT l.home FROM house_devices d JOIN house_links l ON l.id = d.link_id WHERE d.id = ?')
    .get([device]);
  return typeof row?.['home'] === 'string' ? row['home'] : null;
};
