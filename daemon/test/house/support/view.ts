import type { HouseGroup, HouseLimits, HousePart, HouseView } from '@xinu/proto';
import { classOfPart } from '../../../src/house/classes.ts';
import { type Ability, type Kind, type Value, iconOf } from '../../../src/house/model.ts';

/** One thing of a house in a test: its name, its kind, its room, and what it says. */
export interface Thing {
  name: string;
  kind: Kind;
  room?: string;
  state: Partial<Record<Ability, Value>>;
  limits?: HouseLimits;
  leaveAlone?: true;
  /** The device gave the name itself. */
  byDevice?: true;
}
export interface PlannedHouse {
  things: Thing[];
  groups?: { name: string; kind: 'group' | 'scene'; members: string[] }[];
  names?: Record<string, string>;
}

const AT = 1_800_000_000_000;
export const idOf = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(26, '0')}`;

/** The view that `GET /house` would give of it, and the names by their ids. */
export function viewOf(h: PlannedHouse): HouseView {
  const rooms = [...new Set(h.things.flatMap((t) => t.room ?? []))].map((name, order) => ({
    ...{ id: idOf('rm', order), name, order },
  }));
  const parts = h.things.map((t, i): HousePart => ({
    ...{ id: idOf('prt', i), device: idOf('dev', i), name: t.name, nameBy: t.byDevice ? 'device' : 'owner' },
    ...{ kind: t.kind, icon: iconOf(t.kind), abilities: Object.keys(t.state) as Ability[] },
    state: Object.entries(t.state).map(([ability, value]) => ({
      ...{ ability: ability as Ability, value: value ?? null, at: AT, source: 'told' as const },
    })),
    ...{ reach: 'ok', since: AT, class: classOfPart(t.kind, t.limits ?? {}), choice: 'ask' },
    ...{ limits: t.limits ?? {}, leaveAlone: t.leaveAlone ?? false, order: i },
    ...(t.room === undefined ? {} : { room: rooms.find((r) => r.name === t.room)?.id ?? '' }),
  }));
  const part = (name: string): string => parts.find((p) => p.name === name)?.id ?? `no part ${name}`;
  const groups = (h.groups ?? []).map((g, i): HouseGroup => ({
    ...{ id: idOf('grp', i), name: g.name, kind: g.kind },
    members: g.members.map((m) => ({ part: part(m) })),
  }));
  return {
    ...{ asOf: AT, place: 'here', line: '', rooms, parts, groups, links: [], candidates: [] },
    names: Object.entries(h.names ?? {}).map(([alias, name]) => ({ alias, part: part(name) })),
    counts: { on: 0, noAnswer: 0, candidates: 0, hubs: 0, speakers: 0 },
  };
}
