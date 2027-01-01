import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RONDO, WAYLINE } from '../../../../tools/fixtures/travel-sites/sites.ts';
import { noChrome } from '../../support/chrome-lab.ts';
import { finds, withTables } from '../../support/spellings.ts';
import {
  ASKS,
  OF_CARS,
  type TravelDay,
  cars,
  compares,
  lookup,
  opens,
  searches,
  takesUp,
  travelDay,
  typesCode,
} from '../../support/travel-day.ts';
import type { TeachDay } from '../../support/teach-day.ts';
import { allows, approvalOf } from '../../support/vault-use-lab.ts';
import { type VaultOwner, vaultOwner } from '../../support/vault-owner.ts';

// The codes of S26 through a running daemon, a real browser and the vault (L89e).

const CODE = 'canary-4417-LARK';
const readsRondo = () =>
  lookup('read', {
    ...{ source: 'Rondo', kind: 'Cars', row: { role: 'listitem' } },
    cells: { total: { label: 'Total' }, class: { label: 'Class' } },
    codeSign: { has: 'Company rate applied' },
  });
const keeps = async (d: TeachDay): Promise<string> => {
  const { chip } = await d.phone.change('POST', '/secrets/vault', {
    item: {
      ...{ space: 'personal', kind: 'code', title: 'Rondo', site: `https://${RONDO}` },
      fields: [{ name: 'code', value: CODE }],
    },
  });
  return (chip as { item: string }).item;
};
const codeOf = (d: TravelDay, run: string): Record<string, unknown> =>
  Object.fromEntries(
    d
      .rows('SELECT DISTINCT source, code FROM task_offers WHERE run_id = ?', run)
      .map((r) => [String(r['source']), r['code']]),
  );

test(
  'journey-s26-codes: a kept code goes into its own site after one yes, its rate says so, and its value stands nowhere',
  { skip: noChrome },
  async (t) => {
    const kept: { item: string; owner?: VaultOwner } = { item: '' };
    const d = await travelDay(t, {
      vaultUse: true,
      async before(day) {
        kept.owner = vaultOwner(day.phone, day.mac.vault);
        await day.phone.sync();
        await kept.owner.setUp();
        kept.item = await keeps(day);
      },
    });
    const { item, owner = assert.fail('nobody has set up the vault') } = kept;
    const task = d.task('trip-search');
    assert.deepEqual(task?.sources.find((s) => s.origin === `https://${RONDO}`)?.items, [item]);

    const asked = await d.asks(
      await d.thread(),
      ASKS,
      takesUp(),
      ...[opens('Rondo'), typesCode('Rondo', 'Company code', () => item)],
      ...[searches('Rondo', OF_CARS), readsRondo()],
      ...[...cars('Wayline'), compares()],
    );
    assert.equal(asked.state, 'needs_owner', d.lines.slice(-8).join(''));
    assert.deepEqual(approvalOf(d).vault?.fields, ['code']);
    assert.ok(!d.hitsAt(RONDO).some((p) => p.startsWith('/results')), 'nothing is searched before the yes');

    await allows({ d, owner });
    assert.equal(await d.settled(asked.run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    const search = d.hitsAt(RONDO).find((p) => p.startsWith('/results')) ?? assert.fail('no search');
    assert.equal(new URL(search, `https://${RONDO}`).searchParams.get('code'), CODE);
    // It went to nobody else, and the place without one says that.
    assert.ok(!d.hitsAt(WAYLINE).some((p) => p.includes(CODE)));
    assert.deepEqual(codeOf(d, asked.run), { rondo: 'yes', wayline: 'no' });

    const told = new Map([
      ['a request', d.script.seen.map((s) => JSON.stringify(s)).join('')],
      ['the log', d.lines.join('')],
      ['the mirror', JSON.stringify([d.phone.applied(), d.phone.frames(), d.phone.state()])],
    ]);
    const rows = withTables(d.root, ({ tables, indexed }) => [...finds(CODE, tables), ...indexed(CODE)]);
    assert.deepEqual([...finds(CODE, told), ...rows], []);
  },
);

test(
  'code-said-later: with the vault closed to bots nothing is asked for, and each row says that it is without the code',
  { skip: noChrome },
  async (t) => {
    const d = await travelDay(t, {
      async before(day) {
        await day.phone.sync();
        await vaultOwner(day.phone, day.mac.vault).setUp();
        await keeps(day);
      },
    });
    const { run, state } = await d.asks(await d.thread(), ASKS, takesUp(), ...cars('Rondo'), compares());
    assert.equal(state, 'succeeded', d.lines.slice(-8).join(''));
    assert.deepEqual(codeOf(d, run), { rondo: 'no' });
    assert.ok(!d.heard.join('').includes('vault.use'), 'the bot is offered no way that is closed');
    assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
  },
);
