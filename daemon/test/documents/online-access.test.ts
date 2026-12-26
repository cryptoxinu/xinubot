import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PRESENT } from '../../src/access/rows.ts';
import type { Called } from '../../src/tools/types.ts';
import { words } from '../support/core-tools.ts';
import { manifests, turnOn, wireAccess } from '../support/full-access.ts';
import { ruleIds } from '../support/policy-table.ts';
import { type Lab, PIECES, asked, done, lab } from './support/orders.ts';

/** The sheet of orders, which only Sam can open, with the list of this build that Sam has signed. */
async function withAccess(t: TestContext): Promise<Lab> {
  const x = await lab(t, { wire: (h) => wireAccess(h, manifests(PRESENT)) });
  turnOn(x.p, [], PRESENT);
  return x;
}
const rules = (x: Lab, c: Called): string[] => ruleIds(x.actionOf(c).decision);
const table = { sheet: 'Data', range: 'A1:E4', headerRows: 1 };
const CANCELLED = [{ field: 'Order', op: 'eq', value: 'A-2' }];
/** Rows go, or change places, and Undo could take back each of them. */
const MOVES: Record<string, JsonObject> = {
  'rows by their numbers': { op: 'structure', kind: 'delete_rows', sheet: 'Data', at: '3' },
  'rows by what they hold': { op: 'arrange', table, remove: CANCELLED },
};

test('online.access: with full access a value goes in unasked, and rows never go without a yes to them', async (t) => {
  const x = await withAccess(t);
  const plain = await x.edit(x.w, x.source, PIECES);
  assert.equal(done(plain)['state'], 'done');
  assert.ok(!rules(x, plain).includes('full_access.asks.rows'));
  for (const [what, change] of Object.entries(MOVES))
    for (const isSteered of [false, true])
      await t.test(`${what}${isSteered ? ', after text from outside' : ''}`, async (t) => {
        const y = await withAccess(t);
        if (isSteered) y.taint(y.w);
        const c = await y.edit(y.w, y.source, change);
        const card = asked(y, c);
        assert.deepEqual([y.sent(), y.edits()], [0, []]);
        assert.ok(rules(y, c).includes('full_access.asks.rows'), rules(y, c).join());
        assert.match(card, /Rows go from this sheet or change places in it/);
        // Undo could bring them back, so that is not the reason.
        assert.match(card, /Undo puts back what stood there/);
        assert.deepEqual(y.p.card(y.actionOf(c).id).body.choices, ['once', 'never', 'deny']);
        assert.equal(done(await y.answer(y.w, c))['state'], 'done');
        assert.deepEqual(y.s.column('A'), ['Order', 'A-1', 'A-3']);
      });
});

test('online.access: a bot that runs everything asks for rows that go, too', async (t) => {
  const x = await lab(t);
  await x.w.end();
  for (const change of Object.values(MOVES)) {
    const w = await x.p.atWork({ mode: 'run_everything' });
    const c = await x.edit(w, x.source, change);
    await w.end();
    assert.equal(c.wait?.needs, 'approval', words(c));
    assert.ok(rules(x, c).includes('full_access.asks.rows'), rules(x, c).join());
  }
  assert.equal(x.sent(), 0);
});
