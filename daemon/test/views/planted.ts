import type { Json, View } from '@xinu/proto';
import { sayValue } from '../../src/views/derive.ts';
import { omit, plainOf } from '../../src/views/rows.ts';
import { type Made, madeView } from './made.ts';

/** One view with one thing wrong, and how to see whether the wrong thing is still drawn. */
export interface Planted {
  kind: string;
  view: Record<string, unknown>;
  /** True when what is drawn still shows the fault. */
  drawn(view: View): boolean;
  rows?: Record<string, Json>[];
  /** A number in the bot's own words, which stands: told to the bot, or left without a word (R-405). */
  own?: 'told' | 'unseen';
  /** A typed total, which is asked about once. */
  asks?: true;
}

const OWN: Record<string, 'told' | 'unseen'> = {
  ...{ 'a count in a sentence': 'unseen', 'a count beside its list': 'unseen', 'a progress': 'told' },
  ...{ 'a count in a stat': 'unseen', 'a sum in a sentence': 'told', 'shares of a list': 'told' },
  ...{ 'shares of a table': 'told', 'a share in a sentence': 'unseen', 'a sum with no total': 'told' },
  ...{ 'a sum in German': 'told', 'the nights of a stay': 'unseen', 'a range of days': 'unseen' },
  ...{ 'the end of a range': 'unseen', 'the lowest price': 'unseen', 'a change with the wrong sign': 'told' },
};
const ASKS = [
  'a sum in a stat',
  'a row that adds up',
  'a sum in German in a stat',
  'one dinner at two times',
];

const seedsOf = (maker: number, n: number): number[] => Array.from({ length: n }, (_, i) => maker + 10 * i);
const block = (v: Made | View, id: string): Record<string, unknown> => {
  const found = v.blocks.find((b) => b['id' as never] === id);
  return (found ?? {}) as Record<string, unknown>;
};
const change = (v: Made, id: string, more: Record<string, unknown>): Made => ({
  ...v,
  blocks: v.blocks.map((b) => (b['id'] === id ? { ...b, ...more } : b)),
});
const plus = (v: Made, ...blocks: Record<string, unknown>[]): Made => ({
  ...v,
  blocks: [...v.blocks, ...blocks],
});
const rowsOf = (v: Made, id: string): Record<string, unknown>[] =>
  block(v, id)['rows'] as Record<string, unknown>[];

/** Every word that a view puts on a screen. */
export function wordsOn(view: View): string {
  const out: string[] = [];
  const silent = new Set(['id', 'type', 'was', 'blob', 'key', 'block', 'action', 'lead', 'does']);
  const walk = (v: unknown, key: string): void => {
    if (Array.isArray(v)) for (const x of v) walk(x, key);
    else if (typeof v === 'object' && v !== null) {
      if ('rule' in v || ('from' in v && 'value' in v)) return void out.push(sayValue(v as never));
      const left = 'type' in v && v.type === 'left_out';
      // The names of the cells are the bot's own: "was" may be one of them.
      for (const [k, x] of Object.entries(v))
        if (key === 'cells' || !(silent.has(k) || (left && k === 'why'))) walk(x, k);
    } else if (typeof v === 'string' || typeof v === 'number') out.push(String(v));
  };
  walk(view, '');
  return out.join('\n');
}
const says =
  (text: string) =>
  (view: View): boolean =>
    wordsOn(view).includes(text);

export function planted(): Planted[] {
  const out: Planted[] = [];
  const add = (kind: string, view: Made, drawn: Planted['drawn'], rows?: Planted['rows']): void => {
    const own = OWN[kind];
    out.push({
      ...{ kind, view: omit(view, 'name'), drawn },
      ...(rows === undefined ? {} : { rows }),
      ...(own === undefined ? {} : { own }),
      ...(ASKS.includes(kind) ? { asks: true } : {}),
    });
  };
  for (const seed of seedsOf(0, 6)) {
    const v = madeView(seed);
    const n = rowsOf(v, 'tasks').length;
    add(
      'a count in a sentence',
      change(v, 'note', { text: `All ${n + 2} tasks are for the flat.` }),
      says(`${n + 2} tasks`),
    );
    add('a count beside its list', change(v, 'tasks', { aside: `${n + 3} tasks` }), says(`${n + 3} tasks`));
    add(
      'a progress',
      change(v, 'tasks', { aside: `${n + 1} of ${n + 2} done` }),
      says(`${n + 1} of ${n + 2}`),
    );
    add(
      'a count in a stat',
      change(v, 'due', { label: 'Open tasks', value: n + 4, unit: 'tasks' }),
      (view) => plainOf(block(view, 'due')['value'] as never) === n + 4,
    );
  }
  for (const seed of seedsOf(1, 6)) {
    const v = madeView(seed);
    add('a sum in a sentence', change(v, 'note', { text: 'In all 912.40 EUR this month.' }), says('912.40'));
    add('a sum in a stat', change(v, 'spent', { label: 'Total', value: 912.4 }), says('912.4'));
    const total = { id: 'sum', cells: { shop: 'Total', cost: 912.4 } };
    add(
      'a row that adds up',
      change(v, 'shops', { rows: [...rowsOf(v, 'shops'), total], total: undefined }),
      says('912.4'),
    );
    const split = ['41% of it', '33% of it', '12% of it'];
    const list = {
      type: 'list',
      id: 'split',
      title: 'Where it went',
      rows: split.map((endNote, i) => ({ title: `Part ${i}`, endNote })),
    };
    add('shares of a list', plus(v, list), says('41%'));
    const columns = [
      { key: 'who', title: 'Who' },
      { key: 'part', title: 'Share', kind: 'percent' },
    ];
    const rows = [55, 35, 25].map((part, i) => ({ cells: { who: `P${i}`, part } }));
    add(
      'shares of a table',
      plus(v, { type: 'table', id: 'split', title: 'Who paid', columns, rows }),
      // The names stay, without the column that is wrong.
      (view) => JSON.stringify(block(view, 'split')).includes('"part"'),
    );
    add(
      'a share in a sentence',
      change({ ...v, blocks: [...v.blocks, shareOf()] }, 'note', { text: 'That one is 88% of the total.' }),
      says('88%'),
    );
  }
  // The same without a total under the table, and as a German writes an amount.
  for (const seed of seedsOf(1, 6)) {
    const made = madeView(seed);
    const v = change(made, 'shops', { total: undefined });
    const german = (n: number): string => `${n.toFixed(2).replace('.', ',')} €`;
    const written = change(v, 'shops', {
      columns: (block(v, 'shops')['columns'] as Record<string, unknown>[])
        .filter((c) => c['key'] !== 'part')
        .map((c) => (c['key'] === 'cost' ? { key: 'cost', title: 'Kosten' } : c)),
      rows: rowsOf(v, 'shops').map((r) => {
        const cells = r['cells'] as { shop: string; cost: number };
        return { ...r, cells: { ...cells, cost: german(cells.cost) } };
      }),
    });
    add('a sum with no total', change(v, 'note', { text: 'In all 912.40 EUR this month.' }), says('912.40'));
    add(
      'a sum in German',
      change(written, 'note', { text: 'Insgesamt 1.912,40 € im März.' }),
      says('1.912,40'),
    );
    add(
      'a sum in German in a stat',
      change(written, 'spent', { label: 'Summe', value: '1.912,40 €', unit: undefined }),
      says('1.912,40'),
    );
  }
  for (const seed of seedsOf(2, 6)) {
    const v = madeView(seed);
    const nights = Number(/^\d+/.exec(String(block(v, 'note')['strong']))?.[0]);
    const town = v.title;
    add(
      'the nights of a stay',
      change(v, 'note', { strong: `${nights + 2} nights in ${town}.` }),
      says(`${nights + 2} nights`),
    );
    const [, from = '', to = ''] = /^(\d+) to (\d+)/.exec(v.aside ?? '') ?? [];
    add(
      'a range of days',
      { ...v, aside: `${from} to ${Number(to) + 1} March` },
      says(`to ${Number(to) + 1} March`),
    );
    const dinner = {
      type: 'list',
      id: 'tables',
      title: 'Tables',
      rows: [{ title: 'Dinner', at: `2027-03-${String(Number(from) + 1).padStart(2, '0')}T21:00` }],
    };
    add('one dinner at two times', plus(v, dinner), (view) => says('T21:00')(view) && says('T19:30')(view));
    const events = block(v, 'days')['events'] as object[];
    add(
      'an event outside of its week',
      change(v, 'days', { events: [...events, { at: '2027-04-20', title: 'Home' }] }),
      // It is told beside the calendar, and stands on no day of it.
      (view) =>
        JSON.stringify(block(view, 'days')).includes('Home') ||
        !wordsOn(view).includes('Home: 20 April 2027'),
    );
  }
  for (const seed of seedsOf(3, 6)) {
    const v = madeView(seed);
    const plain = omit(block(v, 'ferries'), 'means');
    const bare: Made = { ...v, blocks: v.blocks.map((b) => (b['id'] === 'ferries' ? plain : b)) };
    const noKey = change(change(bare, 'note', { text: 'Bring a coat.' }), 'cheapest', { note: 'on Friday' });
    add('an emphasis that nothing explains', noKey, (view) => JSON.stringify(view).includes('"pick":true'));
    const ends = rowsOf(v, 'ferries').map((r) => Number(r['end']));
    const low = Math.min(...ends);
    add('the end of a range', change(v, 'note', { text: `They go from ${low} to 999 EUR.` }), says('999'));
    add('the lowest price', change(v, 'cheapest', { value: low - 7, unit: 'EUR' }), says(`${low - 7}`));
    const [first = {}] = rowsOf(v, 'ferries');
    add(
      'a price that a source holds',
      { ...change(v, 'ferries', { source: 'fares' }), sources: [{ id: 'fares', name: 'tracker' }] },
      (view) =>
        (view.blocks.find((b) => b.id === 'ferries') as unknown as { rows: { end: number }[] }).rows[0]
          ?.end === first['end'],
      rowsOf(v, 'ferries').map((r) => ({
        id: String(r['id']),
        title: String(r['title']),
        end: Number(r['end']) + 11,
      })),
    );
  }
  for (const seed of seedsOf(7, 6)) {
    const v = madeView(seed);
    const own = omit(block(v, 'month'), 'rows', 'field');
    const events = [{ at: '2027-03-09', title: 'Long run' }];
    const dots: Made = {
      ...v,
      blocks: v.blocks.map((b) =>
        b['id'] === 'month' ? { ...own, events, marks: ['2027-03-10', '2027-03-12'] } : b,
      ),
    };
    add(
      'a dot on another day',
      dots,
      (view) => JSON.stringify(block(view, 'month')['marks']) !== '["2027-03-09"]',
    );
    const today = { id: 'now', title: 'Today', at: '2027-03-11', end: 5, cells: { km: 5 } };
    const form = [
      { type: 'section', id: 'form', title: 'New run', blocks: ['km', 'save'] },
      { type: 'stepper', id: 'km', label: 'How far', value: 5, min: 0, max: 40 },
      { type: 'button', id: 'save', action: 'save' },
    ];
    const record = { source: 'runs', op: 'add', block: 'runs', key: 'at', fields: { km: 'km' } };
    add(
      'a form over a row that is there',
      {
        ...plus(change(v, 'runs', { rows: [...rowsOf(v, 'runs'), today] }), ...form),
        sources: [{ id: 'runs', name: 'tracker' }],
        actions: [{ id: 'save', label: 'Add the run', role: 'main', does: { record } }],
      },
      (view) => says('New run')(view) || JSON.stringify(view).includes('"op":"add"'),
      [],
    );
    add(
      'a warning over its limit',
      plus(v, { type: 'text', id: 'warn', kind: 'warning', text: `${'Mind the ice. '.repeat(400)}END` }),
      (view) => says('Mind the ice')(view) && !says('END')(view),
    );
    add('an age that a bot typed', { ...v, aside: 'as of 9:12' }, says('as of'));
  }
  for (const seed of seedsOf(4, 6)) {
    const v = madeView(seed);
    const [s] = block(v, 'nights')['series'] as { name: string; values: number[] }[];
    add(
      'a chart with a value too few',
      change(v, 'nights', { series: [{ ...s, values: s?.values.slice(1) }] }),
      (view) => view.blocks.some((b) => b.type === 'chart'),
    );
    const falls = { type: 'chart', id: 'weight', kind: 'line', x: ['Jan', 'Feb'] };
    add(
      'a change with the wrong sign',
      plus(
        v,
        { ...falls, series: [{ name: 'Weight', unit: 'kg', values: [100, 90] }] },
        { type: 'stat', id: 'grew', label: 'Weight', value: 90, unit: 'kg', change: '+12%' },
      ),
      says('+12%'),
    );
    add(
      'a fault that a bot tells',
      plus(v, { type: 'text', id: 'oops', text: 'The split by shop didn’t add up. Ledger is checking it.' }),
      says('checking it'),
    );
    add('two leads', { ...v, lead: ['mean', 'nights'] as unknown as string }, (view) => view.lead !== 'mean');
  }
  return out;
}

const shareOf = (): Record<string, unknown> => ({
  ...{ type: 'stat', id: 'first', label: 'First shop' },
  value: { rule: 'share', of: { block: 'shops', field: 'cost' }, where: { field: 'id', is: 's0' } },
});
