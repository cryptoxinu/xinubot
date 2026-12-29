import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { SiteEntry } from '../../../src/tasks/sites/list.ts';
import {
  GAP_MS,
  PER_DAY,
  type Turn,
  endTurn,
  expirePace,
  noteRefusal,
  takeTurn,
} from '../../../src/tasks/sites/pace.ts';
import { finished } from '../../support/finished-run.ts';
import { tempStore } from '../../support/temp-store.ts';

const RONDO = 'https://rondo.example';
const DAY = 86_400_000;
const NOON = Date.UTC(2027, 2, 1, 12);

function lab(t: TestContext) {
  const { store, newId } = tempStore(t);
  const run = (bot: string): string =>
    store.tx((tx) => {
      const id = finished(newId, tx, { bot, state: 'running' });
      tx.prepare('UPDATE runs SET ended_at = NULL WHERE id = ?').run([id]);
      return id;
    });
  return {
    store,
    run,
    take: (runId: string, now: number, entry: SiteEntry | null = null, origin = RONDO): Turn =>
      store.tx((tx) => takeTurn(tx, origin, { runId, now, entry })),
    end: (runId: string, now: number): void =>
      store.tx((tx) => {
        endTurn(tx, RONDO, { runId, now });
      }),
    refused: (runId: string, now: number): boolean =>
      store.tx((tx) => noteRefusal(tx, RONDO, { runId, now })),
  };
}

test('pace: two bots share the pace of a site, one looks at a time, and another site is not held up', (t) => {
  const { take, end, run } = lab(t);
  const [a, b] = [run('primary'), run('atlas')];
  assert.equal(take(a, NOON), null);
  assert.deepEqual(take(b, NOON + GAP_MS + 1), { waitMs: GAP_MS, why: 'in_work' });
  assert.equal(take(b, NOON, null, 'https://kestrel.example'), null);
  end(a, NOON + 60_000);
  assert.deepEqual(take(b, NOON + 60_000 + 4_000), { waitMs: GAP_MS - 4_000, why: 'gap' });
  assert.equal(take(b, NOON + 60_000 + GAP_MS), null);
});

test('pace: a run that ended without a word holds nobody up', (t) => {
  const { take, run, store } = lab(t);
  const [a, b] = [run('primary'), run('atlas')];
  assert.equal(take(a, NOON), null);
  store.tx((tx) => tx.prepare('UPDATE runs SET ended_at = 1 WHERE id = ?').run([a]));
  assert.equal(take(b, NOON + GAP_MS), null);
});

test('pace: the looks of all runs make one count, and each run has a row of its own', (t) => {
  const { take, end, run, store } = lab(t);
  const runs = [run('primary'), run('atlas')];
  for (let i = 0; i < PER_DAY; i++) {
    const id = runs[i % 2] ?? '';
    assert.equal(take(id, NOON + i * GAP_MS), null, String(i));
    end(id, NOON + i * GAP_MS);
  }
  assert.equal(take(runs[0] ?? '', NOON + PER_DAY * GAP_MS), 'day');
  const rows = store.readTx((r) => r.prepare('SELECT * FROM site_pace').all());
  assert.equal(rows.length, runs.length, 'each run must have its own pace row');
  assert.deepEqual(
    rows
      .map(({ run_id, count, in_work }) => ({ run_id, count, in_work }))
      .toSorted((x, y) => runs.indexOf(String(x['run_id'])) - runs.indexOf(String(y['run_id']))),
    runs.map((run_id) => ({ run_id, count: PER_DAY / 2, in_work: 0 })),
  );
});

test('pace: a day has its count, the next one a new one, and an entry only makes it slower', (t) => {
  const { take, run } = lab(t);
  const a = run('primary');
  for (let i = 0; i < PER_DAY; i++) assert.equal(take(a, NOON + i * GAP_MS), null, String(i));
  assert.equal(take(a, NOON + PER_DAY * GAP_MS), 'day');
  assert.equal(take(a, NOON + DAY), null);
  const slow: SiteEntry = {
    ...{ names: ['Rondo'], origin: RONDO, link: `${RONDO}/terms`, readOn: '2027-03-01' },
    pace: { gapMs: 30_000, perDay: 2 },
  };
  assert.deepEqual(take(a, NOON + DAY + GAP_MS, slow), { waitMs: 20_000, why: 'gap' });
  assert.equal(take(a, NOON + DAY + 30_000, slow), null);
  assert.equal(take(a, NOON + DAY + 60_000, slow), 'day');
  const fast = { ...slow, pace: { gapMs: 1, perDay: 900 } };
  assert.deepEqual(take(a, NOON + DAY + 31_000, fast), { waitMs: GAP_MS - 1_000, why: 'gap' });
});

test('refusal-stops: three refusals within a week are said once, and then counted anew', (t) => {
  const { take, end, run, refused } = lab(t);
  // Whichever run it was: the site has sent the same person away.
  const [a, b] = [run('primary'), run('atlas')];
  take(a, NOON);
  assert.equal(refused(a, NOON), false);
  end(a, NOON);
  take(b, NOON + DAY);
  assert.deepEqual(
    [1, 2, 3, 4].map((d) => refused(b, NOON + d * DAY)),
    [false, true, false, false],
  );
  // The two of before are longer ago than a week by then.
  assert.equal(refused(b, NOON + 13 * DAY), false);
});

test('pace-expires: which site was looked at is forgotten after a week, and no sooner', (t) => {
  const { take, run, store } = lab(t);
  const a = run('primary');
  take(a, NOON);
  take(a, NOON + 3 * DAY, null, 'https://kestrel.example');
  const left = (now: number): string[] =>
    store.tx((tx) => {
      expirePace(tx, now);
      return tx
        .prepare('SELECT origin FROM site_pace')
        .all()
        .map((x) => String(x['origin']));
    });
  assert.equal(left(NOON + 7 * DAY).length, 2);
  assert.deepEqual(left(NOON + 7 * DAY + 1), ['https://kestrel.example']);
  assert.deepEqual(left(NOON + 11 * DAY), []);
});
