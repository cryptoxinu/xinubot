import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { idMaker } from '../../src/ids.ts';
import type { Offer } from '../../src/tasks/compare/offer.ts';
import { putOffers } from '../../src/tasks/compare/store.ts';
import { finished } from '../support/finished-run.ts';
import { until } from '../support/model-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { catches, items, older, says } from './catch-lab.ts';

/*
 * R-545 for the pages that a lookup keeps as proof of its prices. Such a page is one file, out of which nobody can take a
 * word, so it goes whole. The prices that were read of it stay.
 */

const VALUE = '4471829';

test('a page that was kept of a lookup goes with the value it can show, also where a later run has it', (t) =>
  withdraw(t, false));
test('a lookup page also goes when the history is cleaned in slices', (t) => withdraw(t, true));

async function withdraw(t: TestContext, long: boolean): Promise<void> {
  const d = await wholeDaemon(t, [says('I see.'), catches(VALUE), says('It is in the vault.')]);
  const blobs = d.host.port('blobs');
  const before = Date.now() - 60_000;
  const threadId = await d.thread();
  assert.equal(await d.ask(threadId, `i always say ${VALUE} when they call me back`), 'succeeded');
  assert.equal(items(d).length, 0, 'nobody takes it for a secret there');
  const here = String(d.rows('SELECT id FROM runs WHERE thread_id = ?', threadId)[0]?.['id']);

  const newId = idMaker(systemClock);
  let sliced = false;
  if (long) {
    const history = await d.thread();
    older(
      d,
      Array.from({ length: 1_010 }, () => ({
        id: newId('msg'),
        threadId: history,
        by: 'bot' as const,
        text: 'The ferry came at noon.',
      })),
    );
    watchFaults((point) => {
      if (point === 'withdrawal.slice') sliced = true;
    });
    t.after(() => watchFaults(null));
  }
  const page = (text: string): string =>
    d.store.tx(
      (tx) =>
        blobs.putIn(tx, new TextEncoder().encode(text), {
          ...{ mediaType: 'application/pdf', origin: 'untrusted', labels: NO_LABELS },
        }).sha256,
    );
  const offer = (runId: string, capture: string, seenAt: number, name: string): Offer => ({
    ...{ id: newId('ofr'), runId, source: 'rondo', account: null, seenAt, kind: 'fare', capture },
    ...{
      fields: { name },
      total: { amount: '98', currency: 'USD', taxes: 'in' },
      freshUntil: seenAt + 60_000,
    },
  });
  const [mine, told, other] = [page('%PDF mine'), page('%PDF told'), page('%PDF other')];
  const beside = d.store.tx((tx) => {
    const run = (): string => finished(newId, tx, { bot: 'primary' });
    const [next, elsewhere, unrelated] = [run(), run(), run()];
    const now = Date.now();
    const all = [
      // Two rows of one page, and a copy in the next run.
      ...[offer(here, mine, now, 'Early'), offer(here, mine, now, 'Late'), offer(next, mine, now, 'Early')],
      offer(elsewhere, told, before, `Member ${VALUE}`),
      offer(unrelated, other, before, 'Noon'),
    ];
    for (const o of all) putOffers(tx, blobs, [o], now);
    return unrelated;
  });

  assert.equal(await d.ask(threadId, 'and now play some music'), 'succeeded', d.lines.slice(-5).join(''));
  if (long) {
    await until(
      'the history is clean',
      () => d.rows("SELECT 1 FROM meta WHERE key GLOB 'vault_withdrawal:*'").length === 0,
      60_000,
    );
    assert.ok(sliced);
  }
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  const isKept = (sha: string): boolean => d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', sha).length === 1;
  assert.deepEqual([isKept(mine), isKept(told), isKept(other)], [false, false, true]);
  assert.deepEqual(
    d.rows('SELECT run_id, capture FROM task_offers WHERE capture IS NOT NULL').map((x) => ({ ...x })),
    [{ run_id: beside, capture: other }],
  );
  // The prices are no secret, and stay.
  assert.equal(d.rows('SELECT 1 FROM task_offers WHERE total IS NOT NULL').length, 5);
}
