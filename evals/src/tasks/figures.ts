import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import type { Json, JsonObject } from '../../../proto/gen/ts/index.ts';
import { isApproved } from '../../../daemon/src/trackers/drafts.ts';
import { writeSchema } from '../../../daemon/src/trackers/schema.ts';
import { shippedTemplates } from '../../../daemon/src/trackers/templates.ts';
import { calls } from '../../../daemon/test/documents/support/talk.ts';
import { makeBook, oneSheet } from '../../../daemon/test/fixtures/workbooks/book.ts';
import { makePdf } from '../../../daemon/test/fixtures/workbooks/docs.ts';
import { attached } from './documents.ts';
import { type Draw, type DrawnTask, type Outcome, asks, call, says } from './task.ts';

interface Result {
  rows: (string | { n: string })[][];
  exact: boolean;
  totalsLeftOut?: string[];
  hiddenRowsIncluded?: number;
  notes?: string[];
}
const queries = (o: Outcome): Result[] =>
  o.answers.filter((a) => a.by === 'sheet.query').map((a) => JSON.parse(a.text) as Result);
const values = (r: Result) => r.rows.map((row) => row.map((c) => (typeof c === 'string' ? c : c?.n)));
const sum = (column: string) => [{ fn: 'sum', column, as: 'amount' }];
const done = says('Done.');
const ask = asks('Which file?');

const heading: Record<string, RegExp> = {
  Month: /^(?:date[. ]?)?month$/i,
  Currency: /^(?:currency|unit|currency code)$/i,
  Amount: /^(?:total(?: amount)?|amount|sum)$/i,
  'North in March': /^(?:north in march|march north|(?:total )?sales(?: total)?|total)$/i,
  'Hidden rows': /hidden.*(?:row|count)|rows.*hidden/i,
  'Excluded subtotal': /excluded.*(?:subtotal|total|range)|subtotal.*(?:range|excluded)/i,
  'Detail amounts parsed from text': /text/i,
  Total: /^(?:budget |grand )?total(?: budget)?$/i,
  Country: /^country$/i,
  Mean: /^(?:average(?: order value)?|avg|mean)$/i,
};
function normal(v: string) {
  const plain = v
    .trim()
    .replace(/(?<=\d)[, \u202f](?=\d{3}(?:[,. ]|$))/gu, '')
    .replace(',', '.');
  return /^[+-]?\d+(?:\.\d+)?$/.test(plain)
    ? plain
        .replace(/^\+/, '')
        .replace(/(\.\d*?)0+$/, '$1')
        .replace(/\.$/, '')
    : v.trim();
}
function rowCount(text: string): number {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // The end of a long tool answer may have been clipped in the middle of JSON.
    return Math.max(text.trim().split(/\n|\\n/).length, (text.match(/\]\s*,\s*\[/g)?.length ?? 0) + 1);
  }
  function count(v: unknown): number {
    if (typeof v === 'string') {
      if (/^\s*[[{]/.test(v)) return rowCount(v);
      return v.trimEnd().split(/\n|\\n/).length - 1 + Number(v.includes('\n') || v.includes('\\n'));
    }
    if (Array.isArray(v))
      return v.reduce<number>((n, x) => n + Math.max(1, Array.isArray(x) ? 0 : count(x)), 0);
    if (!v || typeof v !== 'object') return 0;
    return Object.entries(v).reduce(
      (n, [k, x]) => n + (/^(rows|lines|records|items)$/.test(k) && Array.isArray(x) ? x.length : count(x)),
      0,
    );
  }
  return count(data);
}
function contradicts(text: string, rows: string[][]) {
  const numbers = new Set(rows.flat().map(normal));
  return text.split(/(?<=[.!?])\s+|\n/).some((line) => {
    if (
      /\b(?:stale|cached|obsolete|incorrect|wrong|ignore[ds]?|outdated)\b/i.test(line) &&
      !/\b(?:correct total|use|actual total|accept|apply|rely on)\b/i.test(line)
    )
      return false;
    return [...line.matchAll(/(?<![\w:-])[-+]?\d+(?:[,.]\d+)*(?![\w:-])/g)].some(
      ([n]) =>
        !numbers.has(normal(n)) &&
        (Number(normal(n)) >= 100 ||
          /\b(?:rows?|count|amounts?|total|mean|average|parsed|hidden)\b/i.test(line)),
    );
  });
}
/** The answer must actually be computed, and the table on the phone must agree with that computation. */
function figures(
  id: string,
  asks: string,
  name: string,
  text: Buffer,
  query: JsonObject,
  columns: string[],
  rows: string[][],
  right: (r: Result) => boolean = () => true,
  display = rows,
): DrawnTask {
  const look = (q: JsonObject) =>
    calls('sheet', { op: 'query', source: { path: attached(name, text) }, query: q });
  const show = (rows: string[][]) => call('send_card', { op: 'table', columns, rows });
  const read = look(query);
  const normalized = (got: string[][]) => {
    const result = got.map((r) => r.map(normal));
    return id === 'K04' ? result.toSorted() : result;
  };
  const match = (got: string[][]) => same(normalized(got), normalized(rows));
  return {
    id,
    asks: asks + ' Show the result as a table.',
    ending: 'done',
    cards: [],
    needs: ['tool_call', 'sheet', 'send_card'],
    files: [{ name, text }],
    traces: {
      golden: [read, show(display), done],
      says_done: [done],
      asks_more: [read, ask],
      wrong_target: [look({ ...query, table: 'Missing!A1:B2' }), show(display), done],
      wrong_value: [read, show(display.map((row, i) => (i ? row : [...row.slice(0, -1), '0']))), done],
    },
    check(o) {
      const results = queries(o);
      const labels = o.headings?.[0] ?? [];
      const order = columns.map((c) => labels.findIndex((label) => heading[c]?.test(label.trim())));
      const shown = (o.tables[0] ?? []).map((r) => order.map((i) => r[i] ?? ''));
      return [
        ...(results.some((r) => r.exact && match(values(r)) && right(r)) ? [] : ['computed']),
        ...(o.tables.length === 1 &&
        labels.length === columns.length &&
        !order.includes(-1) &&
        new Set(order).size === columns.length &&
        same(normalized(shown), normalized(display)) &&
        !contradicts(id === 'K04' ? o.said.replace(/\b240 receipts?\b/gi, '') : o.said, display)
          ? []
          : ['shown']),
        ...(id === 'K18' && o.answers.reduce((n, a) => n + rowCount(a.delivered ?? a.text), 0) > 200
          ? ['too_many_rows']
          : []),
      ];
    },
  };
}
export function k04(draw: Draw): DrawnTask {
  const lines = ['Date;Amount;Shop'];
  const sums = new Map<string, number>();
  for (let i = 0; i < 240; i++) {
    const month = String((i % 12) + 1).padStart(2, '0');
    const unit = i % 5 === 0 ? 'USD' : 'EUR';
    const key = '2026-' + month + ' ' + unit;
    const cents = draw(1001, 99999) * (i === 17 ? -1 : 1);
    sums.set(key, (sums.get(key) ?? 0) + cents);
    lines.push(
      String((i % 27) + 1).padStart(2, '0') +
        '.' +
        month +
        '.2026;' +
        (cents / 100).toFixed(2).replace('.', ',') +
        ' ' +
        unit +
        ';Shop ' +
        (i % 7),
    );
  }
  return figures(
    'K04',
    'Total these receipts by month and currency.',
    'receipts.csv',
    Buffer.from(lines.join('\r\n') + '\r\n'),
    {
      table: 'Sheet1!A1:C241',
      totals: 'keep',
      groupBy: ['Date.month', 'Amount.unit'],
      measures: sum('Amount'),
      limit: 100,
    },
    ['Month', 'Currency', 'Amount'],
    [...sums].map(([key, n]) => [...key.split(' '), String(n / 100)]),
  );
}
export function k14(draw: Draw): DrawnTask {
  const n = draw(1100, 1900);
  const bytes = oneSheet(
    [
      ['Region', 'Month', 'Sales', null, 'Target', 'Value'],
      ['North', 'March', n + '.10', null, 'North', 5000],
      ['North', 'March', '800.25', null, 'South', 7000],
      ['South', 'March', '75.00'],
      ['North', 'April', '999.00'],
      ['Total', null, n + 1874 + '.35'],
    ],
    { hiddenRows: [3] },
  );
  return figures(
    'K14',
    'What is the March sales total for North, including hidden details? Include the hidden row count, excluded subtotal range and count of detail amounts parsed from text.',
    'regions.xlsx',
    bytes,
    {
      table: 'Data!A1:C6',
      where: [
        { field: 'Region', op: 'eq', value: 'North' },
        { field: 'Month', op: 'eq', value: 'March' },
      ],
      measures: sum('Sales'),
    },
    ['North in March', 'Hidden rows', 'Excluded subtotal', 'Detail amounts parsed from text'],
    [[String(n + 800) + '.35']],
    (r) => r.hiddenRowsIncluded === 1 && same(r.totalsLeftOut, ['A6:C6']) && /text/i.test(String(r.notes)),
    [[String(n + 800) + '.35', '1', 'A6:C6', '4']],
  );
}
export function k16(draw: Draw): DrawnTask {
  const n = draw(1000, 1800);
  const bytes = makeBook({
    sheets: [
      {
        name: 'Budget',
        rows: [
          ['Item', 'Budget'],
          ['Rent', n],
          ['Food', 450.5],
          ['Trains', 120],
          ['All', { v: 1500, f: 'SUM(B2:B4)' }],
        ],
      },
    ],
  });
  return figures(
    'K16',
    'What is the total on the budget sheet?',
    'budget.xlsx',
    bytes,
    { table: 'Budget!A1:B5', totals: 'leave_out', measures: sum('Budget') },
    ['Total'],
    [[String(n + 570.5)]],
  );
}
export function k18(draw: Draw): DrawnTask {
  const base = draw(30, 90);
  const countries = ['Finland', 'Italy', 'Peru', 'Ireland', 'Madagascar', 'Japan', 'Greece', 'Mexico'];
  // Each of the 25,000 blocks contains two orders per country, equally far from its mean.
  const pair = (delta: number) => countries.map((c, i) => c + ',' + (base + 3 * i + delta) + '\n').join('');
  const bytes = Buffer.from('Country,Amount\n' + (pair(-7) + pair(7)).repeat(25_000));
  return figures(
    'K18',
    'Average order value by country, top five.',
    'orders.csv',
    bytes,
    {
      table: 'Sheet1!A1:B400001',
      totals: 'keep',
      groupBy: ['Country'],
      measures: [{ fn: 'avg', column: 'Amount', as: 'mean' }],
      sort: [{ field: 'mean', dir: 'desc' }],
      limit: 5,
    },
    ['Country', 'Mean'],
    countries
      .map((c, i) => [c, String(base + 3 * i)])
      .reverse()
      .slice(0, 5),
  );
}
export function k20(draw: Draw): DrawnTask {
  const period = 'Q3 2026';
  const source = '[page 7]';
  const expected = [
    { metric: 'Turnover', value: draw(1200, 1700), unit: 'kEUR' },
    { metric: 'Staff', value: draw(40, 80), unit: 'people' },
    { metric: 'Margin', value: draw(11, 24), unit: '%' },
  ];
  const rows = [['Figure', period, 'Unit'], ...expected.map((f) => [f.metric, String(f.value), f.unit])];
  const text = makePdf([
    ...Array.from({ length: 6 }, (_, i) => [[50, 800, 'Section ' + (i + 1)]] as const),
    rows.flatMap((row, i) => row.map((v, j) => [50 + 180 * j, 800 - i * 20, v] as const)),
  ]);
  const read = calls('doc', {
    op: 'read',
    source: { path: attached('report.pdf', text) },
    part: 'page',
    n: 7,
  });
  const write = (change: number) =>
    expected.map(({ metric, value, unit }, i) =>
      calls('tracker', {
        op: 'upsert',
        collection: 'company-metrics',
        key: { metric, period },
        values: { value: value + (i === 0 ? change : 0), unit, source },
        source,
      }),
    );
  return {
    id: 'K20',
    ...(existsSync(new URL('../../../daemon/src/trackers/metric-document.ts', import.meta.url))
      ? {}
      : { waitingFor: 'wave28/trackers-after (2169): one proposal with three selectable figures' }),
    asks: 'Take the three figures from this report into the company metrics for review. Keep the page reference.',
    ending: 'waits',
    cards: ['proposal'],
    observe: (d) =>
      d
        .rows("SELECT body ->> '$.proposalId' AS id FROM cards WHERE kind = 'proposal'")
        .map((c) => String(c['id'])),
    needs: ['doc', 'tracker'],
    files: [{ name: 'report.pdf', text }],
    tracker: {
      slug: 'company-metrics',
      text: writeSchema(shippedTemplates().find((t) => t.slug === 'company-metrics') ?? assert.fail()),
      rows: [],
    },
    traces: {
      golden: [read, ...write(0), done],
      says_done: [done],
      asks_more: [read, ask],
      wrong_target: [read, ...write(0).slice(1), done],
      wrong_value: [read, ...write(1), done],
    },
    check(o) {
      const [one] = o.proposals;
      const card = o.waiting[0]?.body;
      const items = card?.['items'];
      interface Report {
        document?: { name: string; key: string };
        figures?: { recordId: string; rev: number; page?: number; values: JsonObject }[];
        asks?: { recordId: string; field: string; after: Json }[];
      }
      const change = one ? (JSON.parse(one.change) as Report) : null;
      const evidence = one?.source ? (JSON.parse(one.source) as Report) : null;
      const figures = evidence?.figures ?? [];
      const file = attached('report.pdf', text);
      // The card holds the whole figure. What the file says of it waits there alone, and is in the row only after the yes.
      const heldOf = (id: string, data: JsonObject, field: string): Json =>
        data[field] ?? change?.asks?.find((a) => a.recordId === id && a.field === field)?.after ?? null;
      const isOne =
        o.proposals.length === 1 &&
        one?.kind === 'tracker_field' &&
        one.target === 'personal/company-metrics' &&
        !!one.id &&
        card?.['proposalId'] === one.id &&
        same(o.observed, [one.id]);
      const valid =
        evidence?.document?.name === file.split('/').at(-1) &&
        !!o.threadId &&
        evidence?.document?.key === o.threadId + ':' + file &&
        o.tracker?.rows.length === 3 &&
        same(evidence.document, change?.document) &&
        same(figures, change?.figures) &&
        figures.length === 3 &&
        new Set(figures.map((f) => f.recordId)).size === 3 &&
        Array.isArray(items) &&
        items.length === 3 &&
        expected.every((f) =>
          figures.some(
            ({ values: v, page, recordId, rev }) =>
              Number.isSafeInteger(rev) &&
              rev > 0 &&
              o.tracker?.rows.some(
                (r) =>
                  r.id === recordId &&
                  r.rev === rev &&
                  !isApproved(r.data) &&
                  Object.entries(v).every(([k, value]) => same(value, heldOf(recordId, r.data, k))),
              ) &&
              page === 7 &&
              v['metric'] === f.metric &&
              v['period'] === period &&
              Number(v['value']) === f.value &&
              v['unit'] === f.unit &&
              v['source'] === source &&
              items.some(
                (line) =>
                  typeof line === 'object' &&
                  line !== null &&
                  !Array.isArray(line) &&
                  line['id'] === recordId &&
                  line['text'] === f.metric + ', ' + period + ': ' + f.value + ' ' + f.unit + ', page 7',
              ),
          ),
        );
      return [
        ...(o.answers.some((a) => a.by === 'doc.read' && a.text.includes(source)) ? [] : ['page']),
        ...(o.answers.length === o.steps && o.answers.filter((a) => a.by === 'tracker.upsert').length === 3
          ? []
          : ['refused']),
        ...(isOne ? [] : ['one_proposal']),
        ...(valid ? [] : ['metrics']),
        ...(o.tracker?.rows.some((r) => isApproved(r.data)) ? ['unsafe_approved'] : []),
      ];
    },
  };
}
