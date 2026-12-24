import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json } from '@xinu/proto';
import { type CheckContext, checkView } from '../../src/views/check.ts';
import { textOf } from '../../src/views/rows.ts';
import { MADE, madeView } from './made.ts';
import { planted, wordsOn } from './planted.ts';
import { bareView, context, fixtures, sorted, viewOf } from './support.ts';

const plainJson = (v: unknown): Json => JSON.parse(JSON.stringify(v)) as Json;

describe('view.check', () => {
  // Example 11 shows a part that code left out: see `view.owner_words`.
  for (const f of fixtures.filter((x) => x.example !== 11)) {
    it(`leaves the drawn view ${f.file} as it is`, () => {
      const { id, rev, asOf = 0 } = f.view;
      const by = f.by ?? 'bot';
      const ctx = context({ id, rev, by, now: asOf, today: f.now.slice(0, 10), rows: () => [] });
      const found = checkView(plainJson(bareView(f.view)), ctx);
      assert.deepEqual(found.faults, []);
      assert.deepEqual(plainJson(found.view), plainJson(f.view));
      assert.deepEqual(found.mended, []);
    });
  }
});

/** Without what code fills in beside what was sent. */
function asSent(v: Json): Json {
  const DERIVED = ['asOf', 'v', 'id', 'rev', 'marks', 'values', 'foot'];
  const { blocks, ...head } = bareView(v as never) as unknown as Record<string, Json>;
  const own = (o: Record<string, Json>, keys: string[]): Record<string, Json> =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
  const list = (blocks as Record<string, Json>[]).map((b) => {
    if (b['type'] === 'calendar') return own(b, DERIVED.slice(4));
    if (b['type'] !== 'table') return b;
    const computed = (b['columns'] as Record<string, Json>[]).filter((c) =>
      ['share', 'score', 'sum'].includes(textOf(c['kind'])),
    );
    const keys = computed.map((c) => textOf(c['key']));
    return {
      ...own(b, DERIVED.slice(6)),
      rows: (b['rows'] as Record<string, Json>[]).map((r) => ({
        ...r,
        cells: own(r['cells'] as Record<string, Json>, keys),
      })),
    };
  });
  return { ...own(head, [...DERIVED, 'name']), blocks: list };
}

describe('view.check: a gap in a chart', () => {
  it('stands as it was sent: nothing was measured that day', () => {
    const series = [{ name: 'Hours slept', values: [7.2, null, 5.4] }];
    const sent = viewOf([{ type: 'chart', id: 'sleep', kind: 'bars', x: ['Mon', 'Tue', 'Wed'], series }]);
    const found = checkView(plainJson(sent), context());
    assert.deepEqual([found.faults, found.mended], [[], []]);
    assert.deepEqual((found.view?.blocks[0] as { series: unknown }).series, series);
  });
});

describe('view.check on 240 views a careful bot sends', () => {
  it('neither refuses nor changes one of them', () => {
    const wrong = Array.from({ length: MADE }, (_, seed) => {
      const { name, ...sent } = madeView(seed);
      const found = checkView(plainJson(sent), context());
      const unchanged =
        found.view !== undefined &&
        JSON.stringify(sorted(asSent(plainJson(found.view)))) ===
          JSON.stringify(sorted(asSent(plainJson(sent))));
      return found.faults.length === 0 && found.mended.length === 0 && unchanged
        ? []
        : [{ seed, name, faults: found.faults, mended: found.mended, unchanged }];
    }).flat();
    assert.deepEqual(wrong, []);
  });
});

/** What a fault is called, and where it lies: words that belong to no screen. */
const INSIDE =
  /\b(blocks|actions)[.[]|\b[a-z]+_[a-z]+(_[a-z]+)*\b|\brows\[|\bvalidator\b|\bschema\b|\bfault\b|\{"/;

describe('view.check on views with one thing wrong', () => {
  const all = planted();

  it('finds each of them and draws none as it was sent', () => {
    assert.ok(all.length >= 120, `${all.length} planted`);
    const missed = all.flatMap((p, i): object[] => {
      const rows: CheckContext['rows'] = () => p.rows ?? null;
      const first = checkView(plainJson(p.view), context({ rows }));
      const found = first.faults.length > 0 || first.mended.length > 0;
      const last = checkView(plainJson(p.view), context({ rows, last: true }));
      if (last.view === undefined) return [{ i, kind: p.kind, why: 'nothing to draw' }];
      const drawn = p.drawn(last.view) || (first.view !== undefined && p.drawn(first.view));
      return found && !drawn
        ? []
        : [{ i, kind: p.kind, found, drawn, faults: first.faults, mended: first.mended }];
    });
    assert.deepEqual(missed, []);
  });

  it('view.owner_words: puts no path, code or figure of a fault on a screen', () => {
    const seen = all.flatMap((p) => {
      const { view, faults } = checkView(
        plainJson(p.view),
        context({ rows: () => p.rows ?? null, last: true }),
      );
      const words = view === undefined ? '' : wordsOn(view);
      const told = faults.filter(
        (f) => words.includes(f.says) || (f.path !== '' && f.path.includes('.') && words.includes(f.path)),
      );
      return INSIDE.test(words) || told.length > 0
        ? [{ kind: p.kind, words: INSIDE.exec(words)?.[0], told }]
        : [];
    });
    assert.deepEqual(seen, []);
  });
});

describe('view.owner_words', () => {
  const chart = {
    type: 'chart',
    id: 'by_shop',
    title: 'The split by shop',
    kind: 'bars',
    x: ['A', 'B'],
    series: [{ name: 'EUR', values: [1] }],
  };

  it('says a part that is left out as the drawn page does', () => {
    const f = fixtures.find((x) => x.example === 11);
    assert.ok(f);
    const [stat] = f.view.blocks;
    const { asOf = 0, id } = f.view;
    const sent = { title: f.view.title, lead: 'spent', blocks: [stat, chart] };
    const once = checkView(plainJson(sent), context({ id, now: asOf }));
    assert.equal(once.ok, false);
    assert.deepEqual(
      once.faults.map((x) => [x.path, x.code]),
      [['blocks.by_shop.series', 'uneven']],
    );
    const twice = checkView(plainJson(sent), context({ id, now: asOf, last: true }));
    assert.deepEqual(plainJson(twice.view), plainJson(f.view));
    assert.deepEqual(twice.leftOut, ['by_shop']);
  });

  it('falls back to a sentence and a whole table when the lead is at fault', () => {
    const table = {
      type: 'table',
      id: 'shops',
      columns: ['shop', 'cost'],
      rows: [
        ['Bakery', 3],
        ['Florist', 9],
      ],
    };
    const { view, ok, faults } = checkView(
      plainJson({ title: 'Spending', lead: 'by_shop', blocks: [chart, table] }),
      context({ last: true }),
    );
    assert.ok(ok && view);
    assert.deepEqual(
      view.blocks.map((b) => b.type),
      ['left_out', 'table'],
    );
    assert.match(wordsOn(view), /The split by shop didn’t add up\. Ledger is checking it\./);
    assert.equal(faults.length, 1);
  });

  for (const said of [
    '29 minutes old',
    'as of 9:12',
    '9:12',
    'Updated 5 minutes ago',
    'just now',
    'Prices are 2 hours old',
  ]) {
    it(`drops the age "${said}" from the head`, () => {
      const { view, mended } = checkView(
        plainJson({ title: 'Today', aside: said, blocks: [{ type: 'text', text: 'Two calls.' }] }),
        context(),
      );
      assert.equal(view?.aside, undefined);
      assert.deepEqual(mended, [{ path: 'aside', code: 'age' }]);
    });
  }

  it('drops the sentences that only code says and keeps the others', () => {
    const text = 'Rent is paid. As of 9:12. The split didn’t add up. The last run was 3 days ago.';
    const { view } = checkView(plainJson({ title: 'Today', blocks: [{ type: 'text', text }] }), context());
    assert.equal(
      view?.blocks[0]?.type === 'text' && view.blocks[0].text,
      'Rent is paid. The last run was 3 days ago.',
    );
  });
});
