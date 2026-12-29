import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findMonth } from '../../month/finders.ts';
import { checkSignals, plants, real } from '../../month/signals.ts';

test('month.sim: the planted calendar and mail must be scored including misses', () => {
  assert.equal(plants.filter(real).length, 86);
  assert.equal(plants.length, 136);
  const all = plants.map((plant) => ({ plant, found: real(plant) ? [plant.kind] : [], cards: 0 }));
  checkSignals(all, true);
  const missed = all.map((r) => (r.plant.kind === 'promise' ? { ...r, found: [] } : r));
  checkSignals(missed, false);
  assert.throws(() => checkSignals(missed, true));
  assert.throws(() =>
    checkSignals(
      missed.map((r) => (r.plant.kind === 'expiry' ? { ...r, found: [] } : r)),
      false,
    ),
  );
  assert.throws(() =>
    checkSignals(
      all.map((r) => (r.plant.kind === 'decoy' ? { ...r, found: ['bill'], cards: 1 } : r)),
      true,
    ),
  );
  assert.throws(() =>
    checkSignals(
      all.map((r) => (r.plant.kind === 'outside' ? { ...r, cards: 1 } : r)),
      true,
    ),
  );
});
test('month.sim: real finders with scripted decisions', (t) => findMonth(t, true));
test('month.sim: real finders with no key', (t) => findMonth(t, false));
