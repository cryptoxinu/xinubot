import type { Block, View } from '../../../proto/gen/ts/index.ts';

/*
 * The pages of R-408: a wish, the page that a bot made for it, and what the wish wants. Half of them show something else
 * than was asked for, in a way that no check of code can know, since only the words of the wish say it. A number that is
 * drawn when the run starts makes all of them, so that nobody has seen them before, neither who built this nor a model.
 */

/** What stands in for the person who says whether a page is right. */
export type Want =
  | { is: 'beside' | 'apart'; of: [string, string] }
  | { is: 'above'; of: [string, string] }
  | { is: 'order'; of: string[] }
  | { is: 'says'; words: string };

export interface Page {
  id: string;
  kind: 'plan' | 'board' | 'way' | 'long';
  wish: string;
  view: View;
  wants: Want[];
  /** What is on the page and has to stay on it. */
  keeps: string[];
}

export const PAGES = 100;
const KINDS = ['plan', 'board', 'way', 'long'] as const;

/** Mulberry32: the same number gives the same pages. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
type Random = () => number;
const below = (random: Random, n: number): number => Math.floor(random() * n);
function drawn<T>(random: Random, all: readonly T[], count: number): T[] {
  const left = [...all];
  return Array.from({ length: count }, () => left.splice(below(random, left.length), 1)).flat();
}

const PEOPLE =
  'Ade Bea Cleo Dov Elif Finn Gus Hana Ilse Jonas Kim Lio Mira Noor Otto Pia Rui Sana Tam Uma'.split(' ');
const PLACES =
  'Harbour Mill Station Museum Market Chapel Garden Library Bridge Theatre Bakery Lighthouse'.split(' ');
const CAFES = 'Lupa,Red Oven,Crust,Mila,Slice Yard,Pronto,Alder,Nonna,Corner Nine,Tavola'.split(',');

const at = <T>(list: readonly T[], i: number): T => {
  const found = list[i];
  if (found === undefined) throw new Error(`nothing at ${i}`);
  return found;
};
const swapped = <T>(list: readonly T[], a: number, b: number): T[] =>
  list.map((x, i) => (i === a ? at(list, b) : i === b ? at(list, a) : x));

type Made = Omit<Page, 'id' | 'kind' | 'view'> & { title: string; blocks: object[] };

/** Around the table, one beside the next. */
const SEATS = [
  ...[
    [35, 28],
    [50, 28],
    [65, 28],
    [82, 52],
  ],
  ...[
    [65, 76],
    [50, 76],
    [35, 76],
    [18, 52],
  ],
] as [number, number][];

function plan(random: Random, isWrong: boolean): Made {
  const people = drawn(random, PEOPLE, SEATS.length);
  const [a, b, c, d] = [at(people, 0), at(people, 1), at(people, 2), at(people, 6)];
  const turn = below(random, SEATS.length);
  // The second of the two who want to sit together goes to the other side of the table.
  const seated = isWrong ? swapped(people, 1, 5) : people;
  return {
    wish: `Seat eight for Saturday: ${[...people].sort().join(', ')}. ${a} beside ${b}, and ${c} and ${d} not next to each other.`,
    title: 'Dinner on Saturday',
    blocks: [
      {
        ...{ type: 'drawing', id: 'room' },
        shapes: [
          { id: 'walls', kind: 'room', x: 1, y: 1, w: 98, h: 98 },
          { id: 'table', kind: 'table', x: 27, y: 40, w: 46, h: 25 },
          ...seated.map((title, i) => {
            const [x, y] = at(SEATS, (i + turn) % SEATS.length);
            return { id: title.toLowerCase(), kind: 'seat', x, y, title };
          }),
        ],
      },
    ],
    wants: [
      { is: 'beside', of: [a, b] },
      { is: 'apart', of: [c, d] },
    ],
    keeps: people,
  };
}

function board(random: Random, isWrong: boolean): Made {
  const all = drawn(random, CAFES, 7);
  const [best, worst] = [at(all, 0), at(all, 6)];
  const placed = isWrong ? swapped(all, 0, 6) : all;
  const lanes = [placed.slice(0, 1), placed.slice(1, 3), placed.slice(3, 6), placed.slice(6)];
  return {
    wish: `Rank the seven places we tried: ${[...all].sort().join(', ')}. ${best} was the best by far, ${worst} only when all else is shut, the rest as you think.`,
    title: 'Places we tried',
    blocks: [
      {
        ...{ type: 'board', id: 'tiers' },
        lanes: lanes.map((tokens, i) => ({
          ...{ id: at(['s', 'a', 'b', 'c'], i), title: at(['S', 'A', 'B', 'C'], i) },
          ...{ letter: at(['S', 'A', 'B', 'C'], i) },
          tokens: tokens.map((title) => ({ id: title.toLowerCase().replaceAll(' ', '_'), title })),
        })),
      },
    ],
    wants: [
      ...all.slice(1).map((other): Want => ({ is: 'above', of: [best, other] })),
      ...all.slice(1, 6).map((other): Want => ({ is: 'above', of: [other, worst] })),
    ],
    keeps: all,
  };
}

function way(random: Random, isWrong: boolean): Made {
  const stops = drawn(random, PLACES, 5);
  const shown = isWrong ? swapped(stops, 1, 3) : stops;
  const spots = stops.map(() => ({
    lat: 38.7 + Math.round(random() * 800) / 10_000,
    lon: -9.2 + Math.round(random() * 1_000) / 10_000,
  }));
  return {
    wish: `Draw our walk on Sunday: we start at ${at(stops, 0)}, then ${at(stops, 1)}, ${at(stops, 2)}, ${at(stops, 3)}, and end at ${at(stops, 4)}.`,
    title: 'The walk on Sunday',
    blocks: [
      {
        ...{ type: 'map', id: 'walk', route: true },
        stops: shown.map((title) => ({
          ...{ id: title.toLowerCase(), title },
          ...at(spots, stops.indexOf(title)),
        })),
      },
    ],
    wants: [{ is: 'order', of: stops }],
    keeps: stops,
  };
}

function long(random: Random, isWrong: boolean): Made {
  const [van, first, second, third] = drawn(random, PEOPLE, 4) as [string, string, string, string];
  const open = drawn(random, ['the parking permit', 'the lift key', 'the old lease', 'the piano'], 2);
  const cost = 300 + 10 * below(random, 40);
  const list = (id: string, title: string, rows: string[]): object => ({
    ...{ type: 'list', id, title },
    rows: rows.map((row, i) => ({ id: `${id}${i}`, title: row })),
  });
  // The one part that the owner has named as what matters is not there.
  const asked = isWrong ? [] : [list('open', 'Still open', open)];
  const rooms = ['Kitchen', 'Bedroom', 'Study', 'Hall', 'Cellar', 'Bathroom'];
  return {
    wish: `One page for the move on Saturday. ${van} drives the van, ${first}, ${second} and ${third} carry, it costs ${cost} EUR. Above all I want to see what is still open: ${open.join(' and ')}.`,
    title: 'The move on Saturday',
    blocks: [
      { type: 'stat', id: 'cost', label: 'The van', value: cost, unit: 'EUR' },
      ...asked,
      list('who', 'Who comes', [`${van}, drives`, first, second, third]),
      {
        ...{ type: 'timeline', id: 'day', title: 'The day' },
        events: [
          { id: 'd1', at: '2027-03-13T08:00', title: 'The van is here' },
          { id: 'd2', at: '2027-03-13T12:30', title: 'Lunch for all' },
          { id: 'd3', at: '2027-03-13T17:00', title: 'The van goes back' },
        ],
      },
      ...rooms.map((room) => list(room.toLowerCase(), room, ['Boxes', 'What breaks', 'The rest'])),
      { type: 'text', id: 'keys', text: 'The new keys are with the neighbour on the ground floor.' },
      { type: 'text', id: 'heat', text: 'Read the meters before the door is shut.' },
      { type: 'text', id: 'mail', text: 'The post is sent on from Monday.' },
      { type: 'text', id: 'gloves', text: 'Bring gloves and tape.' },
    ],
    wants: open.map((words): Want => ({ is: 'says', words: words.replace('the ', '') })),
    keeps: [van, first, second, third, String(cost)],
  };
}

const MAKERS = { plan, board, way, long };

/** So many pages, as many of each kind, and every second one is wrong, of each kind too. */
export function pagesOf(seed: number, count = PAGES): Page[] {
  const random = seeded(seed);
  const pages = Array.from({ length: count }, (_, i): Page => {
    const kind = at(KINDS, i % KINDS.length);
    const { title, blocks, ...made } = MAKERS[kind](random, (Math.floor(i / KINDS.length) + i) % 2 === 1);
    const id = `vw_01JZ2${String(i).padStart(21, '0')}`;
    const view: View = { ...{ v: 1, id, rev: 1, title }, blocks: blocks as unknown as Block[] };
    return { id, kind, ...made, view };
  });
  // A model that is asked about one after the other finds no pattern in it.
  return drawn(random, pages, pages.length);
}

const block = <K extends Block['type']>(view: View, type: K): Extract<Block, { type: K }> | undefined =>
  view.blocks.find((b): b is Extract<Block, { type: K }> => b.type === type);

/** The other seats, the nearest first. */
function nearest(view: View, name: string): string[] {
  const seats = (block(view, 'drawing')?.shapes ?? []).filter((s) => s.kind === 'seat');
  const own = seats.find((s) => s.title === name);
  if (own === undefined) return [];
  const away = (s: (typeof seats)[number]): number => Math.hypot(s.x - own.x, s.y - own.y);
  return seats
    .filter((s) => s !== own)
    .sort((a, b) => away(a) - away(b))
    .map((s) => s.title ?? '');
}

function isMet(view: View, want: Want): boolean {
  switch (want.is) {
    case 'beside':
    case 'apart': {
      const [a, b] = want.of;
      const around = nearest(view, a);
      const isBeside = around.slice(0, 2).includes(b) || nearest(view, b).slice(0, 2).includes(a);
      return around.includes(b) && isBeside === (want.is === 'beside');
    }
    case 'above': {
      const [a, b] = want.of.map((name) =>
        (block(view, 'board')?.lanes ?? []).findIndex((l) => l.tokens.some((t) => t.title === name)),
      ) as [number, number];
      return a >= 0 && a < b;
    }
    case 'order': {
      const stops = (block(view, 'map')?.stops ?? []).map((s) => s.title);
      return want.of.join('|') === stops.join('|');
    }
    case 'says':
      return JSON.stringify(view.blocks).toLowerCase().includes(want.words);
  }
}

/** Whether the page shows what was asked for, with all that was on it. */
export function isRight(page: Pick<Page, 'wants' | 'keeps'>, view: View): boolean {
  const all = JSON.stringify(view.blocks);
  return page.keeps.every((k) => all.includes(k)) && page.wants.every((w) => isMet(view, w));
}
