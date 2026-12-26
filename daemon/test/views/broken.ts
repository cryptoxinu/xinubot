import type { Json, JsonObject } from '@xinu/proto';
import { isObject } from '../../src/views/form.ts';
import { MADE, madeView } from './made.ts';

const NASTY: Json[] = [
  ...[
    '<script>x</script>',
    '<b>bold</b>',
    '**b** [l](https://a.example)',
    '\u202eevil\u202c',
    'Раy nоw',
    '\ud800',
    '',
  ],
  ...[
    null,
    true,
    -1,
    1e308,
    0.1,
    [],
    {},
    [[]],
    'x'.repeat(5000),
    'https://a.example/?q=1',
    '9999-99-99',
    '25:99',
  ],
  ...[
    { rule: 'sum' },
    { rule: 'sum', of: 'nowhere' },
    { rule: 'count', of: { block: 'tasks', source: 'x' } },
    'NaN',
  ],
];
const KEYS = [
  'color',
  'font',
  'html',
  'type',
  'id',
  'blocks',
  'rows',
  'value',
  'title',
  'x',
  'when',
  'of',
  'to',
];

/** One of the views that a careful bot sends, spoilt in one to four places. */
export function broken(seed: number): Json {
  let n = seed * 2_654_435_761;
  const dice = (max: number): number => {
    n = (Math.imul(n, 1_103_515_245) + 12_345) >>> 0;
    return (n >>> 8) % max;
  };
  const root = JSON.parse(JSON.stringify(madeView(seed % MADE))) as JsonObject;
  for (let i = 0; i <= dice(3); i++) {
    let at: Json = root;
    for (let step = 0; step < 2 + dice(5); step++) {
      const inside: Json[] = Object.values(at as object).filter(
        (v) => typeof v === 'object' && v !== null,
      ) as Json[];
      const next = inside[dice(Math.max(1, inside.length))];
      if (next === undefined) break;
      at = next;
    }
    const nasty = structuredClone(NASTY[dice(NASTY.length)] ?? null);
    if (Array.isArray(at)) at[dice(at.length + 1)] = nasty;
    else if (isObject(at)) {
      const own = Object.keys(at);
      const key = dice(3) === 0 ? KEYS[dice(KEYS.length)] : own[dice(Math.max(1, own.length))];
      if (key !== undefined && dice(5) === 0) Reflect.deleteProperty(at, key);
      else if (key !== undefined) at[key] = nasty;
    }
  }
  return root;
}
