import { sayNumber } from '../../src/views/numbers.ts';

/** Views as a careful bot would send them, made from a seed: every number in a sentence is the one the rows make. */
export interface Made {
  name: string;
  title: string;
  lead: string;
  aside?: string;
  blocks: Record<string, unknown>[];
  actions?: Record<string, unknown>[];
  sources?: Record<string, unknown>[];
  [key: string]: unknown;
}

class Dice {
  #n: number;
  constructor(seed: number) {
    this.#n = seed * 7919 + 17;
  }
  /** A whole number from `from` to `to`. */
  int(from: number, to: number): number {
    this.#n = (Math.imul(this.#n, 1_103_515_245) + 12_345) >>> 0;
    return from + ((this.#n >>> 8) % (to - from + 1));
  }
  one<T>(list: readonly T[]): T {
    const found = list[this.int(0, list.length - 1)];
    if (found === undefined) throw new Error('nothing to choose from');
    return found;
  }
  some<T>(list: readonly T[], n: number): T[] {
    return list
      .map((v) => ({ v, at: this.int(0, 1_000_000) }))
      .sort((a, b) => a.at - b.at)
      .slice(0, n)
      .map(({ v }) => v);
  }
}

const TASKS = [
  'Water the ferns',
  'Book the van',
  'Call the plumber',
  'Send the slides',
  'Fix the gate',
  'Order filters',
];
const SHOPS = ['Greengrocer', 'Bakery', 'Bookshop', 'Pharmacy', 'Hardware', 'Fishmonger', 'Florist'];
const PEOPLE = ['Noor', 'Tam', 'Rui', 'Ilse', 'Ade', 'Kim', 'Bo'];
const TOWNS = ['Porto', 'Ghent', 'Turku', 'Malmo', 'Graz', 'Lyon'];
const FERRIES = ['Seaway', 'Northlink', 'Blue Star', 'Coastal', 'Isle Line'];

const two = (n: number): string => String(n).padStart(2, '0');
const day = (d: number): string => `2027-03-${two(d)}`;
const sum = (list: number[]): number => list.reduce((s, n) => s + n, 0);

type Maker = (d: Dice) => Made;

const tasks: Maker = (d) => {
  const names = d.some(TASKS, d.int(4, 6));
  const rows = names.map((title, i) => ({
    id: `t${i}`,
    title,
    done: d.int(0, 2) === 0,
    cells: { due: d.int(0, 1) === 1 },
  }));
  const late = rows.filter((r) => r.cells.due).length;
  return {
    name: 'tasks',
    title: d.one(['This week', 'Things to do', `${names.length} tasks`]),
    lead: 'tasks',
    blocks: [
      {
        type: 'list',
        id: 'tasks',
        title: 'Open tasks',
        lead: 'tick',
        rows,
        aside: { rule: 'progress', of: { block: 'tasks' }, unit: 'done' },
      },
      {
        type: 'stat',
        id: 'due',
        label: 'Due',
        value: { rule: 'count', of: { block: 'tasks' }, where: { field: 'due', is: true } },
        unit: 'due today',
      },
      {
        type: 'text',
        id: 'note',
        text: d.one([
          `All ${names.length} tasks are for the flat. Two hours should do it.`,
          late > 1
            ? `${late} tasks are due, and the plumber only answers until 17:00.`
            : 'Nothing here is urgent.',
          'The van costs 45 EUR a day; 3 days are booked.',
        ]),
      },
    ],
    actions: [{ id: 'plan', label: 'Plan my day', role: 'soft', does: { ask: 'Plan my day around these.' } }],
  };
};

const spending: Maker = (d) => {
  const rows = d
    .some(SHOPS, d.int(3, 7))
    .map((shop, i) => ({ id: `s${i}`, cells: { shop, cost: d.int(400, 9000) / 100 } }));
  const total = sum(rows.map((r) => r.cells.cost));
  const most = Math.max(...rows.map((r) => r.cells.cost));
  return {
    name: 'spending',
    title: 'Spending in March',
    lead: 'spent',
    blocks: [
      {
        type: 'stat',
        id: 'spent',
        label: 'Spent',
        value: { rule: 'sum', of: { block: 'shops', field: 'cost' }, unit: 'EUR' },
        unit: 'EUR',
      },
      {
        type: 'table',
        id: 'shops',
        title: 'By shop',
        columns: [
          { key: 'shop', title: 'Shop' },
          { key: 'cost', title: 'Cost', kind: 'money', unit: 'EUR', decides: true },
          { key: 'part', title: 'Share', kind: 'share', of: ['cost'] },
        ],
        rows,
        total: ['cost'],
        sort: '-cost',
      },
      {
        type: 'text',
        id: 'note',
        text: d.one([
          `In all ${sayNumber(total, 'EUR')} EUR. The dearest was ${sayNumber(most, 'EUR')} EUR.`,
          `It adds up to ${Math.floor(total + 0.5)} EUR, about what February was.`,
          'You set 250 EUR as the most for a month.',
          'Prices rose by 3% this year, so says the news.',
        ]),
      },
    ],
  };
};

const trip: Maker = (d) => {
  const from = d.int(2, 12);
  const nights = d.int(3, 7);
  const town = d.one(TOWNS);
  return {
    name: 'trip',
    title: town,
    aside: `${from} to ${from + nights} March`,
    lead: 'plan',
    blocks: [
      {
        type: 'timeline',
        id: 'plan',
        events: [
          { id: 'e1', at: `${day(from)}T0${d.int(6, 9)}:15`, title: 'Train to the airport', state: 'done' },
          {
            id: 'e2',
            at: `${day(from)}T11:40`,
            title: `Flight to ${town}`,
            state: 'now',
            leg: '2 h 10, one bag each',
          },
          {
            id: 'e3',
            at: `${day(from)}T16:00`,
            title: 'Keys at the flat',
            detail: 'Ring at number 4',
            state: 'next',
          },
        ],
      },
      {
        type: 'calendar',
        id: 'days',
        kind: 'week',
        from: day(from),
        to: day(from + nights),
        day: day(from),
        events: [
          { id: 'd1', at: day(from), title: 'Arrive' },
          { id: 'd2', at: `${day(from + 1)}T19:30`, title: 'Dinner' },
        ],
      },
      { type: 'stat', id: 'nights', label: 'Nights', value: { rule: 'nights', of: { block: 'days' } } },
      {
        type: 'text',
        id: 'note',
        strong: `${nights} nights in ${town}.`,
        text: d.one([
          'Rain on two days, so the museum stands first.',
          'Breakfast is 9 EUR and starts at 7:30.',
          'Bring the 2 blue cards.',
        ]),
      },
    ],
    actions: [
      { id: 'swap', label: 'Move dinner', role: 'quiet', does: { ask: 'Find another evening for dinner.' } },
    ],
  };
};

const fares: Maker = (d) => {
  const lines = d.some(FERRIES, d.int(3, 5));
  const rows = lines.map((line, i) => ({
    id: `f${i}`,
    title: line,
    detail: `${d.int(2, 9)} hours`,
    end: d.int(40, 180) + i,
    ...(i === 0 ? { pick: true } : {}),
  }));
  const ends = rows.map((r) => r.end);
  const [best = ''] = lines;
  const named = d.int(0, 1) === 1;
  return {
    name: 'fares',
    title: 'Ferries on Friday',
    lead: 'cheapest',
    blocks: [
      {
        type: 'stat',
        id: 'cheapest',
        label: 'Cheapest',
        value: { rule: 'min', of: { block: 'ferries', field: 'end' }, unit: 'EUR' },
        note: { rule: 'min', of: { block: 'ferries', field: 'end' }, show: 'title' },
      },
      {
        type: 'list',
        id: 'ferries',
        title: 'Ferries',
        unit: 'EUR',
        rows,
        sort: 'end',
        ...(named ? {} : { means: 'The one with a cabin' }),
      },
      {
        type: 'text',
        id: 'note',
        text: `${named ? `Take ${best}: it has a cabin. ` : ''}The ${rows.length} ferries go from ${Math.min(...ends)} to ${Math.max(...ends)} EUR.`,
      },
    ],
  };
};

const habit: Maker = (d) => {
  const n = d.int(7, 14);
  const values = Array.from({ length: n }, () => d.int(50, 90) / 10);
  return {
    name: 'habit',
    title: 'Sleep',
    lead: 'mean',
    blocks: [
      {
        type: 'stat',
        id: 'mean',
        label: 'A night, on average',
        value: { rule: 'mean', of: { block: 'nights', field: 'Hours' }, unit: 'h' },
      },
      {
        type: 'chart',
        id: 'nights',
        title: 'Hours a night',
        aside: `${n} nights`,
        kind: d.one(['bars', 'line']),
        x: values.map((_, i) => day(i + 1)),
        series: [{ name: 'Hours', values }],
        unit: 'h',
        goal: 7,
      },
      {
        type: 'text',
        id: 'note',
        text: d.one([
          'You said 7 hours is enough for you.',
          'Three late trains in this week.',
          'The clock went forward on the 28th.',
        ]),
      },
    ],
  };
};

const decision: Maker = (d) => {
  const flats = d.some(TOWNS, 3).map((t, i) => ({
    id: `r${i}`,
    cells: { flat: `${t} Street`, rent: d.int(600, 1400), noise: d.int(1, 9) },
  }));
  return {
    name: 'decision',
    title: 'Three flats',
    lead: 'best',
    blocks: [
      {
        type: 'stat',
        id: 'best',
        label: 'Fits best',
        value: { rule: 'max', of: { block: 'flats', field: 'fit' }, show: 'flat' },
      },
      {
        type: 'table',
        id: 'flats',
        sort: '-fit',
        columns: [
          { key: 'flat', title: 'Flat' },
          { key: 'rent', title: 'Rent', kind: 'money', unit: 'EUR', decides: true },
          { key: 'noise', title: 'Noise', kind: 'number' },
          {
            key: 'fit',
            title: 'Fit',
            kind: 'score',
            parts: [
              { field: 'rent', control: 'w_rent', good: 'low' },
              { field: 'noise', control: 'w_quiet', good: 'low' },
            ],
          },
        ],
        rows: flats,
      },
      { type: 'section', id: 'matters', title: 'What matters', blocks: ['w_rent', 'w_quiet'] },
      { type: 'slider', id: 'w_rent', label: 'Rent', min: 0, max: 100, value: d.int(10, 90) },
      { type: 'slider', id: 'w_quiet', label: 'Quiet', min: 0, max: 100, value: d.int(10, 90) },
    ],
    actions: [
      { id: 'visit', label: 'Ask for a visit', role: 'soft', does: { ask: 'Ask when I can see it.' } },
    ],
  };
};

const chores: Maker = (d) => {
  const people = d.some(PEOPLE, 4);
  const [first = '', second = ''] = people;
  return {
    name: 'chores',
    title: 'Who cooks',
    lead: 'turns',
    blocks: [
      {
        type: 'list',
        id: 'turns',
        title: 'This month',
        lead: 'letters',
        rows: people.map((title, i) => ({
          id: `p${i}`,
          title,
          letters: title.slice(0, 1),
          end: d.int(1, 6),
          endNote: 'times',
        })),
      },
      {
        type: 'choice',
        id: 'who',
        kind: 'chips',
        label: 'Not in the mood',
        options: people.map((title, i) => ({ id: `o${i}`, title })),
        many: true,
        value: [],
      },
      {
        type: 'text',
        id: 'note',
        text: `${first} swapped with ${second} last week. Nobody cooks on the 14th.`,
      },
    ],
    actions: [
      { id: 'mix', label: 'Shuffle', role: 'soft', does: { local: { op: 'shuffle', block: 'turns' } } },
      {
        id: 'sort',
        label: 'By times',
        role: 'quiet',
        does: { local: { op: 'sort', block: 'turns', field: '-end' } },
      },
    ],
  };
};

const month: Maker = (d) => {
  const days = d
    .some(
      Array.from({ length: 28 }, (_, i) => i + 1),
      d.int(3, 8),
    )
    .sort((a, b) => a - b);
  return {
    name: 'month',
    title: 'Runs',
    aside: 'March',
    lead: 'count',
    blocks: [
      { type: 'stat', id: 'count', value: { rule: 'count', of: { block: 'runs' } }, unit: 'runs this month' },
      {
        type: 'calendar',
        id: 'month',
        kind: 'month',
        from: day(1),
        to: day(31),
        rows: 'runs',
        field: 'km',
        means: 'The darker, the further',
      },
      {
        type: 'list',
        id: 'runs',
        title: 'Runs',
        unit: 'km',
        rows: days.map((n, i) => ({
          id: `r${i}`,
          title: `Along the river`,
          at: day(n),
          end: d.int(3, 12),
          cells: { km: d.int(3, 12) },
        })),
      },
      {
        type: 'text',
        id: 'note',
        text: d.one([`${days.length} runs this month. Keep it easy on Mondays.`, 'Shoes last 700 km or so.']),
      },
    ],
    actions: [{ id: 'log', label: 'Log a run', role: 'soft', does: { ask: 'I want to log a run.' } }],
  };
};

const recipe: Maker = (d) => {
  const grams = [d.int(300, 600), d.int(150, 400), d.int(5, 15)];
  return {
    name: 'recipe',
    title: 'Flatbread',
    lead: 'photo',
    blocks: [
      {
        type: 'media',
        id: 'photo',
        kind: 'one',
        pictures: [{ blob: 'ab'.repeat(32), caption: 'Last time', alt: 'Flatbread on a board' }],
      },
      { type: 'stepper', id: 'people', label: 'For', min: 1, max: 12, value: d.int(2, 6), unit: 'people' },
      {
        type: 'list',
        id: 'parts',
        title: 'You need',
        unit: 'g',
        rows: ['Flour', 'Water', 'Salt'].map((title, i) => ({ id: `i${i}`, title, end: grams[i] })),
      },
      {
        type: 'tabs',
        id: 'pages',
        tabs: [
          { id: 'need', title: 'Need', blocks: ['parts'] },
          { id: 'do', title: 'Do', blocks: ['steps'] },
        ],
      },
      {
        type: 'list',
        id: 'steps',
        title: 'Steps',
        lead: 'number',
        rows: [
          { title: 'Knead for 8 minutes' },
          { title: 'Rest', detail: 'An hour, under a cloth' },
          { title: 'Bake at 240°' },
        ],
      },
      { type: 'text', id: 'hot', kind: 'warning', text: 'The stone stays hot for an hour.' },
    ],
  };
};

const cup: Maker = (d) => {
  const [a = '', b = '', c = '', e = ''] = d.some(PEOPLE, 4);
  const scores = [d.int(0, 2), d.int(0, 2)];
  return {
    name: 'cup',
    title: 'Chess cup',
    lead: 'next',
    blocks: [
      { type: 'stat', id: 'next', label: 'Final', value: `${a} against ${c}`, note: 'Saturday at 14:00' },
      {
        type: 'tree',
        id: 'cup',
        kind: 'cup',
        nodes: [
          {
            id: 's1',
            to: 'f',
            round: 'Semi-finals',
            sides: [
              { title: a, score: 3, won: true },
              { title: b, score: scores[0] },
            ],
            done: true,
          },
          {
            id: 's2',
            to: 'f',
            round: 'Semi-finals',
            sides: [
              { title: c, score: 3, won: true },
              { title: e, score: scores[1] },
            ],
            done: true,
          },
          { id: 'f', round: 'Final', sides: [{ title: a }, { title: c }] },
        ],
      },
    ],
  };
};

const MAKERS = [tasks, spending, trip, fares, habit, decision, chores, month, recipe, cup];

export const madeView = (seed: number): Made => {
  const make = MAKERS[seed % MAKERS.length];
  if (make === undefined) throw new Error('no maker');
  return make(new Dice(seed));
};
export const MADE = 240;
