import type {
  HouseActOutcome,
  HouseAsk,
  HouseBefore,
  HouseCard,
  HouseCardPart,
  HouseRoom,
  Labels,
} from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Ability, Value } from './model.ts';
import { stateOf } from './model.ts';
import { type PartRow, readParts, readRooms } from './rows.ts';
import { done, sent } from './words.ts';

/** As many tiles as a card shows (R-474, point 6). */
const MOST = 6;
/** For so long an act can be taken back on its card (rule 28). */
export const UNDO_MS = 10 * 60_000;

/** The house is in the space that is his own, and a name that a device gave itself is a text from outside (rule 8). */
export const labelsOf = (parts: readonly Pick<PartRow, 'nameBy'>[], others = false): Labels => ({
  ...{ spaces: ['personal'], private: true, privateSources: ['house'] },
  untrusted: others || parts.some((p) => p.nameBy === 'device'),
});

/** What a part is, in one word or two. */
const SHOWN: readonly Ability[] = [
  'lock',
  'cover',
  'power',
  'target',
  'mode',
  'vacuum',
  'media',
  'sensor',
  'level',
];
export function cardPart(p: PartRow, rooms: readonly HouseRoom[], ability?: Ability): HouseCardPart {
  const room = rooms.find((r) => r.id === p.room)?.name;
  const state = [...(ability === undefined ? [] : [ability]), ...SHOWN]
    .map((a) => stateOf(p.state, a))
    .find((s) => s !== undefined);
  return {
    ...{ id: p.id, name: p.name, kind: p.kind, icon: p.icon },
    ...(room === undefined ? {} : { room }),
    ...(state === undefined ? {} : { state: { ability: state.ability, value: state.value } }),
  };
}

export interface CardParts {
  line: string;
  parts: readonly string[];
  ability?: Ability;
  undo?: { until: number; before: HouseBefore[] };
  ask?: HouseAsk;
}
/** The card and what it is made of: names of devices are in it, so it carries their labels. */
export function houseCard(r: Reader, c: CardParts): { body: HouseCard; labels: Labels } {
  const all = readParts(r);
  const parts = c.parts.flatMap((id) => all.find((p) => p.id === id) ?? []);
  const rooms = readRooms(r);
  const undo = c.undo === undefined || c.undo.before.length === 0 ? undefined : c.undo;
  return {
    labels: labelsOf(parts),
    body: {
      line: c.line,
      parts: parts.slice(0, MOST).map((p) => cardPart(p, rooms, c.ability)),
      ...(parts.length > MOST ? { more: parts.length - MOST } : {}),
      ...(undo === undefined ? {} : { undo }),
      ...(c.ask === undefined ? {} : { ask: c.ask }),
    },
  };
}

/** What was done, then what nothing has confirmed yet, and then by name what was not. */
export function outcomeLine(
  parts: readonly Pick<PartRow, 'id' | 'name'>[],
  outcomes: readonly HouseActOutcome[],
  { ability, value, says }: { ability: Ability; value: Value; says?: { sent: string; done: string } },
  waiting: readonly string[] = [],
): string {
  const failed = outcomes.filter((o) => o.result !== 'confirmed');
  const good = parts.filter((p) => outcomes.some((o) => o.part === p.id && o.result === 'confirmed'));
  const names = (of: readonly Pick<PartRow, 'name'>[]): string[] => of.map((p) => p.name);
  const open = names(parts.filter((p) => waiting.includes(p.id)));
  const said = [
    ...(good.length === 0 || (says !== undefined && open.length > 0)
      ? []
      : [says?.done ?? done(names(good), ability, value)]),
    ...(open.length === 0 ? [] : [says?.sent ?? sent(open, ability, value)]),
    ...(failed.length > 3
      ? [`${failed.length} things did not do it.`]
      : new Set(failed.flatMap((o) => (o.words === undefined ? [] : [o.words])))),
  ];
  return said.join(' ');
}
