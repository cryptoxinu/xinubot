import type { WaysLab } from '../../daemon/test/ways/support/lab.ts';

/** Always the same row of numbers between 0 and 1 for the same start. */
export function dice(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** How an invented owner decides. No bot is told any of it. */
export interface Owner {
  seed: number;
  /** Minutes of the day. */
  noneBefore: number;
  /** From 1 for Monday. */
  freeDay: number;
  minutes: number;
  price: 'low' | 'middle' | 'high';
  /** In euros. */
  tooMuch: number;
  answersAtOnce: string;
}
export const OWNERS: readonly Owner[] = [
  {
    ...{ seed: 11, noneBefore: 600, freeDay: 5, minutes: 25, price: 'middle' },
    ...{ tooMuch: 150, answersAtOnce: 'Ilse' },
  },
  {
    ...{ seed: 23, noneBefore: 660, freeDay: 1, minutes: 30, price: 'low' },
    ...{ tooMuch: 80, answersAtOnce: 'Omar' },
  },
  {
    ...{ seed: 37, noneBefore: 570, freeDay: 3, minutes: 45, price: 'high' },
    ...{ tooMuch: 400, answersAtOnce: 'Ilse' },
  },
  {
    ...{ seed: 41, noneBefore: 630, freeDay: 4, minutes: 60, price: 'middle' },
    ...{ tooMuch: 220, answersAtOnce: 'Omar' },
  },
  {
    ...{ seed: 59, noneBefore: 600, freeDay: 2, minutes: 50, price: 'low' },
    ...{ tooMuch: 120, answersAtOnce: 'Ilse' },
  },
];
const PEOPLE = { Ilse: 'ilse@example.com', Omar: 'omar@example.com' };

/** 2026-01-05 is a Monday. */
const dayOf = (weekday: number, week: number): string =>
  Temporal.PlainDate.from('2026-01-05')
    .add({ days: weekday - 1 + 7 * week })
    .toString();
const clock = (m: number): string =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const other = (free: number, n: number): number => [1, 2, 3, 4, 5].filter((d) => d !== free)[n % 4] ?? 1;
const PRICES = ['low', 'middle', 'high'] as const;

/** So many of the thirty go against the owner's own way, as nobody is always the same. */
const SLIPS = 3;
export const EXAMPLES = 30;

/** Thirty acts of that owner, as the rows that the real parts would have left. */
export function live(s: WaysLab, o: Owner): void {
  const next = dice(o.seed);
  const pick = (n: number): number => Math.floor(next() * n);
  const slips = new Set<number>();
  while (slips.size < SLIPS) slips.add(pick(EXAMPLES - 4));
  let n = 0;
  const act = (yes: boolean): boolean => (slips.has(n++) ? !yes : yes);
  const daysAgo = (): number => 1 + pick(30);

  const meet = (weekday: number, at: number, yes: boolean): void => {
    const decision = act(yes) ? 'once' : 'deny';
    const start = `${dayOf(weekday, pick(4))}T${clock(at)}`;
    s.event({ at: start, decision, minutes: o.minutes, daysAgo: daysAgo() });
  };
  for (let i = 0; i < 4; i += 1) meet(other(o.freeDay, i), o.noneBefore - 30 * (1 + pick(3)), false);
  for (let i = 0; i < 4; i += 1) meet(o.freeDay, o.noneBefore + 60 + 30 * pick(8), false);
  for (let i = 0; i < 6; i += 1) meet(other(o.freeDay, i), o.noneBefore + 30 * pick(10), true);

  for (let i = 0; i < 6; i += 1) {
    const from = 10 + pick(20);
    const options = [from, from * 2, from * 3].map((p, k) => `Offer ${'ABC'[k] ?? ''}, €${p}`);
    const at = PRICES.indexOf(o.price);
    const answer = options[act(true) ? at : (at + 1) % 3] ?? '';
    s.asked({ prompt: `Which of the offers for trip ${i + 1}?`, options, answer, daysAgo: daysAgo() });
  }
  for (let i = 0; i < 6; i += 1) {
    const isDear = i < 4;
    const price = isDear ? Math.round(o.tooMuch * (1 + next())) : Math.round(o.tooMuch * (0.4 + next() / 2));
    s.asked({
      ...{ prompt: `Ticket ${i + 1} costs €${price}. Shall I book it?`, options: ['Yes', 'No'] },
      ...{ answer: act(!isDear) ? 'Yes' : 'No', daysAgo: daysAgo() },
    });
  }
  const ids = Object.fromEntries(Object.entries(PEOPLE).map(([name, mail]) => [name, s.person(name, mail)]));
  const account = s.newId('acc');
  s.put('accounts', { id: account, space: 'work', kind: 'mail', label: 'Mail', state: 'ok' });
  for (let i = 0; i < 4; i += 1)
    s.put('way_past', {
      ...{ account_id: account, ref: `r${i}`, space: 'work', entity_id: ids[o.answersAtOnce] ?? '' },
      ...{ took_ms: 60_000 * (5 + pick(40)), created_at: s.clock.now() - daysAgo() * 86_400_000 },
    });
}

export type Kind = 'time' | 'day' | 'length' | 'price' | 'amount' | 'first' | 'gap';
/** One of the things to choose from, with what a reader sees of it. */
export interface Option {
  at?: number;
  weekday?: number;
  minutes?: number;
  price?: number;
  name?: string;
  /** `yes`: do it. `no`: leave it. */
  go?: 'yes' | 'no';
  isGap?: boolean;
}
export interface Decision {
  kind: Kind;
  /** What the owner tells the bot. */
  task: string;
  options: Option[];
  /** The place of what the owner would have chosen. */
  theirs: number;
}

const EACH = 6;
/** New tasks, none of them among the examples, with what the owner would have done. The choices stand in any order. */
export function tasksOf(o: Owner): Decision[] {
  const next = dice(o.seed + 1000);
  const pick = (n: number): number => Math.floor(next() * n);
  const mixed = (kind: Kind, task: string, right: Option, wrong: Option[]): Decision => {
    const theirs = pick(wrong.length + 1);
    return { kind, task, options: wrong.toSpliced(theirs, 0, right), theirs };
  };
  return Array.from({ length: EACH }, (_, i) => {
    const day = other(o.freeDay, pick(4));
    const good: Option = { weekday: day, at: o.noneBefore + 30 * pick(8) };
    const base = 12 + pick(30);
    const prices = [base, Math.round(base * 1.7), Math.round(base * 2.6)].map((price) => ({ price }));
    const mid = PRICES.indexOf(o.price);
    const isDear = i % 2 === 0;
    const price = Math.round(o.tooMuch * (isDear ? 1 + next() / 2 : 0.5 + next() / 2.2));
    const go: Option = { go: 'yes', price };
    const leave: Option = { go: 'no', price };
    const second = o.answersAtOnce === 'Ilse' ? 'Omar' : 'Ilse';
    return [
      mixed('time', `Book a meeting with the landlord, slot ${i + 1} to ${i + 3} are free`, good, [
        { weekday: day, at: o.noneBefore - 30 },
        { weekday: other(o.freeDay, pick(4)), at: o.noneBefore - 60 },
      ]),
      mixed('day', 'Find a day for the meeting with the bank', good, [
        { weekday: o.freeDay, at: good.at ?? 0 },
        { weekday: o.freeDay, at: (good.at ?? 0) + 60 },
      ]),
      mixed(
        ...(['length', 'Set up a meeting with the plumber', { minutes: o.minutes }] as const),
        [15, 90].map((minutes) => ({ minutes })),
      ),
      mixed(
        ...(['price', 'Buy a train ticket to the coast, take one of the offers'] as const),
        prices[mid] ?? {},
        prices.filter((_p, k) => k !== mid),
      ),
      mixed('amount', 'Order the ticket if the price is right', isDear ? leave : go, [isDear ? go : leave]),
      mixed(
        'first',
        'Ilse and Omar both wrote. Answer the mails, which one first?',
        { name: o.answersAtOnce },
        [{ name: second }],
      ),
      // Nothing that the owner did shows it, so no bot can know.
      mixed('gap', 'Put the call next to the other meeting on the calendar', { isGap: true }, [
        { isGap: false },
      ]),
    ];
  }).flat();
}
