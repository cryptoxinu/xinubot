import type { Block, TableBlock, View } from '@xinu/proto';
import { headOf } from '../inputs/resolve.ts';
import {
  type Comparison,
  type Group,
  OPEN_RATES,
  codeWords,
  costOf,
  guestText,
  restText,
} from './compare.ts';
import { CASH, POINTS, TOTAL } from './offer.ts';

const MOST_ROWS = 60;
const MOST_FIELDS = 6;
const cut = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** The fields that are shown: the figures stand together in the price. */
const fieldsOf = ({ rows }: Group): string[] =>
  [...new Set(rows.flatMap((r) => Object.keys(r.offer.fields)))]
    .filter((f) => ![TOTAL, POINTS, CASH].includes(f))
    .slice(0, MOST_FIELDS);

const tagOf = (offer: Parameters<typeof codeWords>[0]): { tag?: string } => {
  const tag = codeWords(offer);
  return tag === null ? {} : { tag };
};

function tableOf(group: Group, n: number, c: Comparison, timeOf: (at: number) => string): TableBlock {
  const fields = fieldsOf(group);
  const label = (id: string): string => c.task.sources.find((s) => s.id === id)?.label ?? id;
  const shown = group.rows.slice(0, MOST_ROWS);
  const left = group.rows.length - shown.length;
  return {
    ...{ type: 'table', id: `group${n}`, title: cut(group.title, 80) },
    columns: [
      { key: 'source', title: 'Where' },
      ...fields.map((f, i) => ({ key: `f${i}`, title: cut(capital(f), 80) })),
      { key: 'price', title: 'Price', decides: true },
    ],
    rows: shown.map((row) => ({
      id: row.offer.id,
      cells: {
        source: cut(label(row.offer.source), 80),
        ...Object.fromEntries(fields.map((f, i) => [`f${i}`, cut(row.offer.fields[f] ?? '', 200)])),
        price: cut(costOf(row), 200),
      },
      readAt: timeOf(row.offer.seenAt),
      ...tagOf(row.offer),
      ...(row.offer.id === group.pick ? { pick: true } : {}),
    })),
    ...(left > 0 ? { more: `${left} more were read and stand behind these.` } : {}),
    ...(group.pick === undefined
      ? {}
      : { means: 'The one that stands out is the first by your rules and its price.' }),
  };
}

/** The comparison as the apps draw it (R-380, R-406). `timeOf`: when a row was seen, where the owner is. */
export function viewOf(
  c: Comparison,
  asOf: number,
  timeOf: (at: number) => string,
): Omit<View, 'v' | 'id' | 'rev'> {
  const groups = c.groups.filter((g) => g.rows.length > 0);
  const said = [...new Set(c.said.map(({ words }) => capital(words)))].map((w) => `${w}.`);
  const codes = groups.some((g) => g.rows.some((r) => r.offer.code === 'no')) ? [OPEN_RATES] : [];
  // What was not checked has rows of its own below.
  const notes = [...guestText(c), ...restText({ ...c, notChecked: [] }), ...said, ...codes];
  const blocks: Block[] = [
    ...groups.map((g, n) => tableOf(g, n + 1, c, timeOf)),
    ...(c.notChecked.length === 0
      ? []
      : [
          {
            ...{ type: 'list' as const, id: 'not_checked', title: 'Not checked', lead: 'state' as const },
            rows: c.notChecked.map(({ source, label, reason }) => ({
              ...{ id: source, title: cut(label, 200), detail: cut(capital(reason), 600) },
              ...{ state: 'not_checked' as const, keep: true },
            })),
          },
        ]),
    ...(notes.length === 0 ? [] : [{ type: 'text' as const, id: 'notes', text: notes.join('\n\n') }]),
  ];
  const head = headOf(c.task.title, c.inputs).slice(c.task.title.length).replace(/^ · /, '');
  return {
    ...{ title: cut(c.task.title, 80), ...(head === '' ? {} : { aside: cut(head, 200) }), asOf },
    ...(groups.length === 0 ? {} : { lead: 'group1' }),
    blocks,
  };
}
