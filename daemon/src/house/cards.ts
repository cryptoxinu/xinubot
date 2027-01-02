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
import { outsideName } from '../policy/outside-name.ts';
import { needsItsWord } from './classes.ts';
import { homeName } from './far/where.ts';
import { inHouse } from './far/words.ts';
import type { Ability, Value } from './model.ts';
import { stateOf } from './model.ts';
import { OWNER, type PartRow, type RoomRow, readParts, readRoomRows } from './rows.ts';
import { areAsked, done, noAnswer, partName, sent, together } from './words.ts';

/** As many tiles as a card shows (R-474, point 6). */
const MOST = 6;
const LONGEST = 1_000;
/** For so long an act can be taken back on its card (rule 28). */
export const UNDO_MS = 10 * 60_000;

/**
 * The house is in the space that is his own, and a name that a device, a bridge or a maker gave is a text from outside
 * (rule 8). `rooms`: those whose names stand in it.
 */
export const labelsOf = (
  parts: readonly (Pick<PartRow, 'nameBy' | 'via'> & Partial<Pick<PartRow, 'state'>>)[],
  others = false,
  o: { space?: string | undefined; rooms?: readonly Pick<RoomRow, 'by'>[] } = {},
): Labels => {
  const { space = 'personal', rooms = [] } = o;
  const named = rooms.flatMap(({ by }) => (by?.startsWith('acc_') === true ? [by] : []));
  return {
    ...{ spaces: [space], private: true },
    // What came through the account of a maker is found by it, when he takes that away with all that was read there.
    privateSources: ['house', ...new Set([...parts.flatMap((p) => p.via?.account ?? []), ...named])],
    untrusted:
      others ||
      parts.some((p) => p.nameBy === 'device' || namesTitle(p)) ||
      rooms.some((r) => r.by !== OWNER),
  };
};

/** What plays has a title that a station or a service wrote. */
const namesTitle = ({ state = [] }: Partial<Pick<PartRow, 'state'>>): boolean =>
  hasTitle(stateOf(state, 'media')?.value);
/** The same of one value, as the log and a card keep it from before. */
export const hasTitle = (told: Value | undefined): boolean =>
  typeof told === 'object' && told !== null && ('title' in told || 'by' in told);
/** Those that a sentence of ours calls by name, in the form that such a sentence gives it too. What they are does not stand in it, so of that nothing counts here. */
export const calledIn = (text: string, parts: readonly PartRow[]): Pick<PartRow, 'nameBy' | 'via'>[] =>
  parts
    .filter((p) => [p.name, outsideName(p.name)].some((name) => name !== '' && text.includes(name)))
    .map(({ nameBy, via }) => ({ nameBy, ...(via === undefined ? {} : { via }) }));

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
    ...(state === undefined
      ? {}
      : { state: { ability: state.ability, value: state.value }, at: state.at, source: state.source }),
  };
}

export interface CardParts {
  line: string;
  parts: readonly string[];
  ability?: Ability;
  undo?: { until: number; before: HouseBefore[] };
  ask?: HouseAsk;
  /** Of the talk that the card is in. */
  space?: string;
  /** What the run had read from outside when its bot asked for this, as on the card of an approval. */
  taintSource?: string;
}
/** The name of the house elsewhere that all of it is in, unless the sentence says it already. */
function whereOf(r: Reader, parts: readonly PartRow[], line: string): string {
  const home = parts[0]?.home;
  if (home === undefined || parts.some((p) => p.home !== home)) return '';
  const name = inHouse(homeName(r, home));
  return line.includes(name.slice(0, -2)) ? '' : name;
}
/** The card and what it is made of: names of devices are in it, so it carries their labels. */
export function houseCard(r: Reader, c: CardParts): { body: HouseCard; labels: Labels; fallback: string } {
  const all = readParts(r);
  const parts = c.parts.flatMap((id) => all.find((p) => p.id === id) ?? []);
  const rooms = readRoomRows(r);
  const undo = c.undo === undefined || c.undo.before.length === 0 ? undefined : c.undo;
  const line = `${whereOf(r, parts, c.line)}${c.line}`.slice(0, LONGEST);
  const isTainted = c.taintSource !== undefined || undo?.before.some((b) => hasTitle(b.value)) === true;
  return {
    // For an app that does not know the kind yet.
    fallback: line,
    // What plays along is named in its line and has no tile on it.
    labels: labelsOf([...parts, ...calledIn(line, all)], isTainted, {
      space: c.space,
      rooms: rooms.filter((x) => line.includes(x.name) || parts.some((p) => p.room === x.id)),
    }),
    body: {
      line,
      parts: parts.slice(0, MOST).map((p) => cardPart(p, rooms, c.ability)),
      ...(parts.length > MOST ? { more: parts.length - MOST } : {}),
      ...(undo === undefined ? {} : { undo }),
      ...(c.ask === undefined ? {} : { ask: c.ask }),
      ...(c.taintSource === undefined ? {} : { taintSource: c.taintSource }),
    },
  };
}

/** One thing that was asked of a part, and what came of it. Null while nobody knows. */
export interface Happened {
  part: Pick<PartRow, 'id' | 'name' | 'kind' | 'limits' | 'home'> & Partial<Pick<PartRow, 'nameBy'>>;
  ability: Ability;
  value: Value;
  outcome: HouseActOutcome | null;
}
/** One sentence for things that were done by one wish. `done` is told what has been confirmed. */
export interface Says {
  sent: string;
  done: string | ((confirmed: readonly Happened[]) => string);
}
/** What was done, then what nothing has confirmed yet, and then by name what was not. */
export function outcomeLine(all: readonly Happened[], says?: Says): string {
  const isOpen = (h: Happened): boolean => h.outcome === null || h.outcome.result === 'sent';
  const isDone = (h: Happened): boolean => h.outcome?.result === 'confirmed';
  const failed = all.filter((h) => !isOpen(h) && !isDone(h));
  const wishes = [...new Map(all.map((h) => [JSON.stringify([h.ability, h.value]), h])).keys()];
  const lines =
    says === undefined
      ? wishes.flatMap((wish) => {
          const same = all.filter((h) => JSON.stringify([h.ability, h.value]) === wish);
          const [good, open] = [same.filter(isDone), same.filter(isOpen)];
          const [watched, others] = [true, false].map((yes) =>
            open
              .filter((h) => needsItsWord(h.part.kind, h.ability, h.value, h.part.limits) === yes)
              .map((h) => h.part),
          ) as [Happened['part'][], Happened['part'][]];
          const [{ ability, value } = { ability: 'power' as const, value: null }] = same;
          return [
            ...(good.length === 0 ? [] : [done(together(good.map((h) => h.part)), ability, value)]),
            ...(watched.length === 0
              ? []
              : [areAsked(watched, { kind: watched[0]?.kind ?? 'other', ability, value })]),
            ...(others.length === 0 ? [] : [sent(together(others), ability, value)]),
          ];
        })
      : all.some(isOpen)
        ? [says.sent]
        : all.some(isDone)
          ? [typeof says.done === 'string' ? says.done : says.done(all.filter(isDone))]
          : [];
  // Those that were silent in one sentence, and each other fault by itself.
  const isSilent = (h: Happened): boolean => h.outcome?.words === noAnswer(partName(h.part));
  const silent = [...new Map(failed.filter(isSilent).map((h) => [h.part.name, h.part])).values()];
  const words = [...new Set(failed.filter((h) => !isSilent(h)).flatMap((h) => h.outcome?.words ?? []))];
  if (silent.length > 0) lines.push(noAnswer(together(silent)));
  // What else came of what was done, as a room that was turned down for it.
  lines.push(...new Set(all.filter(isDone).flatMap((h) => h.outcome?.words ?? [])));
  return [...lines, ...(words.length > 3 ? [`${words.length} things did not do it.`] : words)].join(' ');
}

/** "Undo" was done. `old`: what of it went back to a value that was old when the act began, and so was not seen. */
export function setBackLine(old: readonly Happened[]): string {
  const parts = [...new Map(old.map((h) => [h.part.id, h.part])).values()];
  if (parts.length === 0) return 'Set back as it was.';
  if (parts.length > 3) return `Set back. ${together(parts)}: as last heard.`;
  const lines = parts.map((part) => {
    const mine = old.filter((h) => h.part.id === part.id);
    // One word for a thing: that it is off, or else how much of it is on.
    const [first] = [
      ...mine.filter((h) => h.ability === 'power' && h.value === 'off'),
      ...mine.filter((h) => h.ability === 'level'),
      ...mine.filter((h) => h.ability !== 'power'),
      ...mine,
    ];
    return first === undefined ? '' : done(partName(part), first.ability, first.value);
  });
  return `Set back as last heard. ${lines.join(' ')}`;
}
