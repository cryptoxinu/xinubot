import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RONDO } from '../../../../tools/fixtures/travel-sites/sites.ts';
import { decidesBy, teachDay } from '../../support/teach-day.ts';
import { TEACHES, TRIP } from '../../support/travel-day.ts';
import { vaultOwner } from '../../support/vault-owner.ts';

// The first step of `journey-s26-codes`, where there is no Chrome.

test('code-of-its-site: a code that was typed with its site is the one of that place in a task taught after it', async (t) => {
  const d = await teachDay(t, {
    writes: () => TRIP,
    chat: decidesBy((words) => (words.startsWith('When I give you') ? { as: 'task' } : null)),
  });
  await d.phone.sync();
  await vaultOwner(d.phone, d.mac.vault).setUp();
  const { chip } = await d.phone.change('POST', '/secrets/vault', {
    item: {
      ...{ space: 'personal', kind: 'code', title: 'Rondo', site: `https://${RONDO}` },
      fields: [{ name: 'code', value: 'canary-4417-LARK' }],
    },
  });
  assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', d.lines.slice(-8).join(''));
  const sources = d.task('trip-search')?.sources ?? [];
  assert.equal(sources.length, 5);
  // The other places get none of it.
  assert.deepEqual(
    sources.flatMap(({ origin, items }) => (items === undefined ? [] : [{ origin, items }])),
    [{ origin: `https://${RONDO}`, items: [(chip as { item: string }).item] }],
  );
});
