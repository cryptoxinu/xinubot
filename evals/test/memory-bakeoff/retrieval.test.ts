import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HAND } from '../../memory-bakeoff/hand.ts';
import { interval, score } from '../../memory-bakeoff/metrics.ts';
import { PARAPHRASE } from '../../memory-bakeoff/pairs.ts';
import { recall } from '../../memory-bakeoff/recall.ts';
import { Rng } from '../../memory-bakeoff/rng.ts';
import { Store, dateRange } from '../../memory-bakeoff/store.ts';
import {
  centre,
  fuse,
  rescore,
  scanBits,
  scanBytes,
  scanFloat,
  toBits,
  toBytes,
} from '../../memory-bakeoff/vectors.ts';
import { buildWorld } from '../../memory-bakeoff/world.ts';

const world = buildWorld(5_000);

test('bakeoff.world: the seed decides everything, and a larger world begins with the smaller one', () => {
  assert.deepEqual(buildWorld(5_000), world);
  const more = buildWorld(6_000);
  assert.deepEqual(more.items.slice(0, 5_000), world.items);
  assert.deepEqual(more.questions, world.questions);
});

test('bakeoff.world: every label points at an item that the question may read', () => {
  const by = new Map(world.items.map((i) => [i.id, i]));
  assert.equal(by.size, world.items.length);
  assert.ok(world.questions.filter((q) => q.split === 'held').length >= 300);
  for (const q of world.questions) {
    assert.equal(q.evidence.length === 0, q.category === 'no_answer', q.id);
    for (const id of q.evidence) {
      assert.equal(by.get(id)?.scope, `space:${q.space}`, q.id);
      assert.equal(by.get(id)?.validTo, '', q.id);
    }
    for (const id of q.foreign) assert.notEqual(by.get(id)?.scope, `space:${q.space}`, q.id);
  }
});

test('bakeoff.world: a paraphrase shares no content word with its evidence', () => {
  const store = new Store(':memory:', [], [], []);
  const small = new Set(
    'a about above after all am an and any are at be because been before but by can could did do doe does for from get go got had has have he her him his how i if in is it its me my no not now of off on one or our out own she so some than that the their them then there they this to up us was we were what when where which who whom why will with would you your'.split(
      ' ',
    ),
  );
  try {
    for (const [text, question] of PARAPHRASE.slice(0, 36)) {
      const [a = [], b = []] = store.stems([text, question]);
      assert.deepEqual(
        a.filter((w) => b.includes(w) && !small.has(w) && !/^(s|t|m)$/.test(w)),
        [],
        question,
      );
      assert.ok(HAND[text] !== undefined, text);
    }
  } finally {
    store.close();
  }
});

test('bakeoff.store: no search gives an item of the other space, a closed value or anything for quotes and operators', () => {
  const store = new Store(':memory:', world.items, world.people, ['l12', 'plain', 'head']);
  try {
    for (const q of world.questions.filter((_, k) => k % 7 === 0))
      for (const hits of [
        store.l12(q),
        store.lexical(q, 'plain'),
        store.focused(q, 60, undefined, 'plain_fts'),
      ])
        for (const h of hits) {
          const i = world.items[h.n];
          assert.ok(i?.scope === 'owner' || i?.scope === `space:${q.space}`);
          assert.equal(i.validTo, '');
        }
    assert.doesNotThrow(() => store.l12({ text: '"a" OR NEAR(b c) * ^x -y', space: 'work' }));
    assert.deepEqual(store.l12({ text: '???', space: 'work' }), []);
  } finally {
    store.close();
  }
});

test('bakeoff.dates: a named month, season or last month becomes days', () => {
  assert.deepEqual(dateRange('dinner last month', '2026-12-15'), { from: '2026-11-01', to: '2026-11-31' });
  assert.deepEqual(dateRange('in October 2025', '2026-12-15'), { from: '2025-10-01', to: '2025-10-31' });
  assert.deepEqual(dateRange('last spring', '2026-12-15'), { from: '2026-03-01', to: '2026-05-31' });
  assert.equal(dateRange('may I ask', '2026-12-15'), undefined);
});

test('bakeoff.vectors: the short scan with an exact second look finds what the full scan finds', () => {
  const dim = 384;
  const n = 400;
  // Eighty groups of five that point nearly the same way.
  const rng = new Rng(2);
  const centres = Array.from({ length: 80 * dim }, () => rng.next() - 0.5);
  const unit = new Float32Array(n * dim);
  for (let i = 0; i < n; i++) {
    const row = unit.subarray(i * dim, (i + 1) * dim);
    for (let k = 0; k < dim; k++) row[k] = (centres[(i % 80) * dim + k] ?? 0) + 0.3 * (rng.next() - 0.5);
    const length = Math.hypot(...row);
    for (let k = 0; k < dim; k++) row[k] = (row[k] ?? 0) / length;
  }
  const all = Uint32Array.from({ length: n }, (_, i) => i);
  const q = unit.slice(5 * dim, 6 * dim);
  const bytes = toBytes(unit);
  const mid = centre(unit, dim);
  const load = (i: number): Int8Array => bytes.subarray(i * dim, (i + 1) * dim);
  const exact = new Set(scanFloat(unit, dim, q, all, 5).map((h) => h.n));
  const short = rescore(scanBytes(bytes, dim, 128, toBytes(q), all, 40), q, load, 5);
  const bits = rescore(scanBits(toBits(unit, dim, mid), dim / 32, toBits(q, dim, mid), all, 40), q, load, 5);
  for (const h of [...short, ...bits]) assert.ok(exact.has(h.n));
  assert.ok(
    !scanFloat(
      unit,
      dim,
      q,
      all.filter((i) => i !== 5),
      400,
    ).some((h) => h.n === 5),
  );
});

test('bakeoff.fuse: found by both comes before found by one', () => {
  const hits = fuse([
    {
      hits: [
        { n: 1, score: 9 },
        { n: 2, score: 8 },
      ],
      weight: 1,
    },
    {
      hits: [
        { n: 2, score: 1 },
        { n: 3, score: 0.5 },
      ],
      weight: 1,
    },
  ]);
  assert.deepEqual(
    hits.map((h) => h.n),
    [2, 1, 3],
  );
});

test('bakeoff.score: rank, outdated and foreign items, and an interval that a seed repeats', () => {
  assert.deepEqual(score('changed', ['old', 'new'], ['new'], ['old'], []), {
    category: 'changed',
    rank: 2,
    stale: true,
    staleOnly: false,
    leak: false,
  });
  assert.deepEqual(score('changed', ['old'], ['new'], ['old'], ['old']), {
    category: 'changed',
    rank: 0,
    stale: true,
    staleOnly: true,
    leak: true,
  });
  assert.deepEqual(interval([1, 0, 1, 1]), interval([1, 0, 1, 1]));
});

test('bakeoff.recall: an embedder that hangs, fails or answers changes who answers, never whether', async () => {
  const words = [{ n: 1, score: 1 }];
  const near = [{ n: 2, score: 1 }];
  const run = (embed: Parameters<typeof recall>[3], ms = 20) =>
    recall(
      'x',
      () => words,
      () => near,
      embed,
      ms,
    );
  assert.equal((await run(() => new Promise(() => undefined))).by, 'text');
  assert.equal((await run(() => Promise.reject(new Error('gone')))).by, 'text');
  assert.equal(
    (
      await run(() => {
        throw new Error('not there');
      })
    ).by,
    'text',
  );
  const both = await run(() => Promise.resolve(new Float32Array(1)), 5_000);
  assert.deepEqual([both.by, both.hits.length], ['hybrid', 2]);
});
