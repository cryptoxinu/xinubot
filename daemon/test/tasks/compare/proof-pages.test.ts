import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Offer } from '../../../src/tasks/compare/offer.ts';
import { dropOffers, expireOffers, putOffers } from '../../../src/tasks/compare/store.ts';
import { finished } from '../../support/finished-run.ts';
import { NO_LABELS, tempStore } from '../../support/temp-store.ts';

// The page that proves a price can show more than the price. It is there as long as a row needs it, and no longer.

const DAY = 86_400_000;

function lab(t: TestContext) {
  const { store, blobs, newId, clock, dir } = tempStore(t);
  const run = (): string => store.tx((tx) => finished(newId, tx, { bot: 'primary' }));
  const page = (words: string): string =>
    store.tx(
      (tx) =>
        blobs.putIn(tx, new TextEncoder().encode(words), {
          ...{ mediaType: 'application/pdf', origin: 'untrusted', labels: NO_LABELS },
        }).sha256,
    );
  const put = (runId: string, source: string, capture: string): void => {
    const now = clock.now();
    const offer: Offer = {
      ...{ id: newId('ofr'), runId, source, account: null, seenAt: now, kind: 'Flights', capture },
      ...{ fields: { total: '241 EUR' }, freshUntil: now + 60_000 },
    };
    store.tx((tx) => {
      putOffers(tx, blobs, [offer], now);
    });
  };
  /** Whether its row and its bytes are there. */
  const has = (sha: string): [row: boolean, file: boolean] => [
    store.readTx((r) => r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([sha])) !== undefined,
    existsSync(join(dir.blobs, sha)),
  ];
  return { store, blobs, clock, run, page, put, has };
}

test('proof-pages: with the last row that a page proves, its bytes go in the same moment', (t) => {
  const x = lab(t);
  const [first, next] = [x.run(), x.run()];
  const [shared, own] = [x.page('%PDF shared'), x.page('%PDF own')];
  // Two rows of one page, and a copy of one of them in the next run of the talk.
  for (const runId of [first, first, next]) x.put(runId, 'farefinch', shared);
  x.put(first, 'larkwing', own);
  const drops = (runId: string, source: string): void => {
    x.store.tx((tx) => {
      dropOffers(tx, x.blobs, { runId, source });
    });
  };
  drops(first, 'larkwing');
  assert.deepEqual(
    [x.has(own), x.has(shared)],
    [
      [false, false],
      [true, true],
    ],
  );
  drops(first, 'farefinch');
  assert.deepEqual(x.has(shared), [true, true]);
  drops(next, 'farefinch');
  assert.deepEqual(x.has(shared), [false, false]);
});

test('proof-pages: a change that is taken back leaves the page where it was', (t) => {
  const x = lab(t);
  const [run, page] = [x.run(), x.page('%PDF kept')];
  x.put(run, 'farefinch', page);
  assert.throws(
    () =>
      x.store.tx((tx) => {
        dropOffers(tx, x.blobs, { runId: run, source: 'farefinch' });
        throw new Error('something else went wrong');
      }),
    /something else/,
  );
  assert.deepEqual(x.has(page), [true, true]);
});

test('proof-pages: after thirty days the rows and their pages go together', async (t) => {
  const x = lab(t);
  const [run, old] = [x.run(), x.page('%PDF old')];
  x.put(run, 'farefinch', old);
  await x.clock.advance(20 * DAY);
  const young = x.page('%PDF young');
  x.put(run, 'larkwing', young);
  await x.clock.advance(11 * DAY);
  x.store.tx((tx) => {
    expireOffers(tx, x.blobs, x.clock.now());
  });
  assert.deepEqual(
    [x.has(old), x.has(young)],
    [
      [false, false],
      [true, true],
    ],
  );
});
