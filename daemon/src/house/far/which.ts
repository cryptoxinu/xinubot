import type { HouseView, MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { saidIn } from '../../runtime/history.ts';
import { messageParts } from '../../runtime/input.ts';
import { asWords } from '../grammar.ts';
import { languageOf } from '../commands.ts';
import { HOME, OWN, homeName, houseOfOwner } from './where.ts';

/** For so long "the kitchen light" is that of the house that was last named or chosen in a talk. */
const REMEMBERED_MS = 30 * 60_000;
const MOST_TALKS = 100;
/** A sentence for the house is short. In a longer text no house is looked for. */
const LONGEST = 400;

/** One house, and nothing of another, as the readers of a sentence see it. */
export interface OneHouse {
  /** `own`, or the id of a house elsewhere. */
  id: string;
  name: string;
  view: HouseView;
}

/** The view of all houses taken apart. With one house it is that view as it is. */
export function housesIn(view: HouseView): OneHouse[] {
  const { homes = [] } = view;
  if (homes.length === 0) return [{ id: OWN, name: HOME, view }];
  return [{ id: OWN, name: HOME }, ...homes.map(({ id, name }) => ({ id: String(id), name }))].map((h) => ({
    ...h,
    view: only(view, h.id),
  }));
}
function only(view: HouseView, id: string): HouseView {
  const isHere = (x: { home?: string }): boolean => (x.home ?? OWN) === id;
  const parts = view.parts.filter(isHere);
  const has = new Set<string>(parts.map((p) => p.id));
  // A group or a scene over two houses is in each of them, with what of it is there.
  const groups = view.groups
    .map((g) => ({ ...g, members: g.members.filter((m) => has.has(m.part)) }))
    .filter((g) => g.members.length > 0);
  const known = new Set<string>(groups.map((g) => g.id));
  return {
    ...view,
    ...{ parts, groups, rooms: view.rooms.filter(isHere) },
    names: view.names.filter(
      (n) => (n.part !== undefined && has.has(n.part)) || (n.group !== undefined && known.has(n.group)),
    ),
  };
}

const any = (phrases: readonly string[]): string =>
  [...phrases]
    .sort((a, b) => b.length - a.length)
    .map((p) =>
      p
        .split(' ')
        .map(RegExp.escape)
        .join(String.raw`\s+`),
    )
    .join('|');
const EDGE = String.raw`[\s,]+`;
const TRIM = new RegExp(`^${EDGE}|${EDGE}$`, 'g');

/** The ways to say a sentence without the name of a house in it. Empty: the name is not in it. */
export function without(text: string, name: string): string[] {
  const { g } = languageOf('en');
  const said = text.normalize('NFKC').replace(/[’`´]/g, "'");
  const bare = name
    .normalize('NFKC')
    .replace(/[’`´]/g, "'")
    .trim()
    .replace(new RegExp(String.raw`^(?:${any(g.articles)})\s+(?=\S)`, 'iu'), '');
  if (bare === '' || said.length > LONGEST) return [];
  const words = bare
    .split(/[\s-]+/)
    .map((w) => RegExp.escape(w))
    .join(String.raw`[\s-]+`);
  const core = String.raw`(?:(?:${any(g.articles)})\s+)?${words}(?:${RegExp.escape(g.possessive)})?(?![\p{L}\p{N}])`;
  const start = String.raw`(?<![\p{L}\p{N}])`;
  const ways = [
    // "at the lake house", then "turn on the lake house lights", where "on" is no place.
    said.replace(new RegExp(String.raw`${start}(?:${any(g.in)})\s+${core}`, 'giu'), ' '),
    said.replace(new RegExp(`${start}${core}`, 'giu'), ' '),
  ];
  return [...new Set(ways.filter((w) => w !== said).map((w) => w.replace(TRIM, '').replace(/\s+/g, ' ')))];
}

/** Whether a room, a group or a thing in this house has the name of a house within its own: "the lake house lamp". */
const hasWithin = ({ view }: OneHouse, name: string): boolean => {
  const inside = asWords(name);
  return [...view.rooms, ...view.groups, ...view.parts.filter((p) => p.nameBy === 'owner')].some((x) =>
    ` ${asWords(x.name)} `.includes(` ${inside} `),
  );
};

/** The houses that a text names. */
function namedIn(text: string, houses: readonly OneHouse[]): { house: OneHouse; ways: string[] }[] {
  const all = houses.length < 2 ? [] : houses.map((house) => ({ house, ways: without(text, house.name) }));
  // "Summer home" holds the name of the house at home, and is one name.
  const isIn = (a: OneHouse, b: OneHouse): boolean =>
    a !== b && ` ${asWords(b.name)} `.includes(` ${asWords(a.name)} `);
  const found = all.filter((h) => h.ways.length > 0);
  return found.filter((h) => !found.some((o) => isIn(h.house, o.house)));
}

/** What a sentence means in one house. */
export interface Reading<T> {
  house: OneHouse;
  means: T;
}
/**
 * What a sentence means in each house in which it means something. Where it names a house, that name is no part of the
 * wish. A text that names two of them is left to a model.
 */
export function readIn<T>(
  text: string,
  houses: readonly OneHouse[],
  read: (words: string, house: OneHouse) => T | null,
): { readings: Reading<T>[]; isNamed: boolean } {
  const at = (house: OneHouse, words: string): Reading<T>[] => {
    const means = read(words, house);
    return means === null ? [] : [{ house, means }];
  };
  const [one, two] = namedIn(text, houses);
  if (one === undefined) return { readings: houses.flatMap((h) => at(h, text)), isNamed: false };
  if (two !== undefined) return { readings: [], isNamed: true };
  // "The office lamp" is a lamp of that name before it is any lamp in the house that is called Office.
  const own = houses.flatMap((h) => (hasWithin(h, one.house.name) ? at(h, text) : []));
  if (own.length > 0) return { readings: own, isNamed: own.length === 1 };
  const ways = one.ways.flatMap((way) => at(one.house, way));
  // Two ways that differ: nobody can tell which was meant.
  const isClear = new Set(ways.map((x) => JSON.stringify(x.means))).size === 1;
  return { readings: isClear ? ways.slice(0, 1) : [], isNamed: isClear };
}

/** What is there in one house, and the names that the owner has given to it and to its rooms. */
export interface There<T> {
  means: T;
  names: readonly string[];
}
/**
 * Whether a text says of a house that something is in it: "the porch camera at the office". In "look at the office door
 * camera" that is said of a camera, so the longer names are left out first, but for one that says itself where it is.
 */
function saysWhere(text: string, house: string, names: readonly string[]): boolean {
  const { g } = languageOf('en');
  const bareOf = (name: string): string => name.replace(new RegExp(`^(?:${any(g.articles)}) (?=.)`, 'u'), '');
  const bare = bareOf(house);
  const where = new RegExp(` (?:${any(g.in)}) (?:(?:${any(g.articles)}) )?${RegExp.escape(bare)} `, 'u');
  const longer = names
    .filter((n) => ` ${n} `.includes(` ${bare} `) && bareOf(n) !== bare && !where.test(` ${n} `))
    .toSorted((a, b) => b.length - a.length);
  return where.test(longer.reduce((left, n) => left.replaceAll(` ${n} `, ' , '), ` ${text} `));
}
/**
 * The same for what no sentence is read for in full, as a look, a scene or a door that a bot has chosen. A house that is
 * named comes first, and it alone counts when the text says that it is there: "the office door camera at the office". What
 * is not in it is then nowhere, and he is asked. Without that a name within one house goes before it when it is said whole
 * and says more, as "the office door camera" does. After it such a name comes only when what is asked for is not in the
 * house that is named.
 */
export function thereIn<T>(
  text: string,
  houses: readonly OneHouse[],
  find: (house: OneHouse) => There<T> | null,
): { readings: Reading<T>[]; isNamed: boolean } {
  const there = houses.flatMap((house) => {
    const found = find(house);
    return found === null ? [] : [{ house, ...found }];
  });
  const as = (all: typeof there): Reading<T>[] => all.map(({ house, means }) => ({ house, means }));
  const [one, two] = namedIn(text, houses);
  if (one === undefined) return { readings: as(there), isNamed: false };
  if (two !== undefined) return { readings: [], isNamed: true };
  const [said, its] = [` ${asWords(text)} `, asWords(one.house.name)];
  const saysOf = (isMore: boolean): typeof there =>
    there.filter(({ names }) =>
      names.map(asWords).some((n) => {
        const isOfIt = ` ${n} `.includes(` ${its} `) && said.includes(` ${n} `);
        return isOfIt && (!isMore || n !== its);
      }),
    );
  const named = there.filter((x) => x.house.id === one.house.id);
  const isThere = saysWhere(
    asWords(text),
    its,
    there.flatMap((x) => x.names.map(asWords)),
  );
  const order = [isThere ? [] : saysOf(true), named, saysOf(false)];
  const found = order.find((x) => x.length > 0 || (isThere && x === named)) ?? [];
  return { readings: as(found), isNamed: found.length === 1 };
}

/** Which house a talk was last about. It is kept in memory alone. */
export class LastHouse {
  readonly #now: () => number;
  readonly #all = new Map<string, { home: string; at: number }>();
  constructor(now: () => number) {
    this.#now = now;
  }
  keep(thread: string, home: string): void {
    this.#all.delete(thread);
    this.#all.set(thread, { home, at: this.#now() });
    if (this.#all.size > MOST_TALKS) this.#all.delete(this.#all.keys().next().value as string);
  }
  in(thread: string): string | null {
    const last = this.#all.get(thread);
    return last === undefined || this.#now() - last.at > REMEMBERED_MS ? null : last.home;
  }
}

/** Of several houses the one that is meant: where the owner is, or else the one this talk was about. Null: he is asked. */
export function chosen<T extends { house: OneHouse }>(
  r: Reader,
  among: readonly T[],
  { device, last }: { device: string; last: string | null },
): T | null {
  const [first, ...others] = among;
  if (first === undefined || others.length === 0) return first ?? null;
  const by = (id: string | null): T | undefined => among.find((x) => x.house.id === id);
  return by(houseOfOwner(r, device, first.house.view.asOf)) ?? by(last) ?? null;
}

/** The own words of a message, with the bot of its talk. Null: it is gone. */
export function saidBefore(r: Reader, id: string): string | null {
  const row = r.prepare("SELECT blocks FROM messages WHERE id = ? AND role = 'owner'").get([id]);
  if (row === undefined) return null;
  const words = saidIn(messageParts(JSON.parse(String(row['blocks'])) as MessageBlock[]))
    .filter((s) => s.by === 'owner')
    .map((s) => s.text)
    .join('\n')
    .trim();
  return words === '' ? null : words;
}

export const nameOfHouse = (r: Reader, id: string): string => (id === OWN ? HOME : homeName(r, id));
