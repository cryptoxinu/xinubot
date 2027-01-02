import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Reader } from '../../src/engine/rows.ts';
import { knownNames } from '../../src/house/known.ts';
import { houseRows } from '../../src/house/purge.ts';
import { removeRows } from '../../src/memory/purge/rows.ts';
import { codeIs } from '../support/temp-store.ts';
import { chatHouse } from './support/chat.ts';
import { type FakeDriver, prt } from './support/fake-house.ts';

const PLUG = { name: 'Kettle of Orla', kind: 'plug', told: { power: 'off' }, room: 'Study' } as const;
type Chat = Awaited<ReturnType<typeof chatHouse>>;
const purge = (h: Chat, ...refs: string[]): void =>
  h.store.tx((x) => {
    const about = { refs, tombstoneId: 'tmb_1', now: 1, digest: (s: string) => `d${s.length}` };
    for (const p of houseRows) removeRows(x, p, about);
  });
/** What a purge of a card takes along of the log. */
const rowsOf = (h: Chat, card: string): string[] =>
  h.store.readTx((r) =>
    r
      .prepare(houseRows.find((p) => p.table === 'house_log')?.goes ?? '')
      .all([JSON.stringify([card])])
      .map((x) => String(x['ref'])),
  );
const acts = (d: FakeDriver): string[] => d.asked.filter((a) => a.startsWith('act'));

test('house.purge: a purged name leaves the thing in the house, guarded as before, and the device does not bring it back', async (t) => {
  const h = await chatHouse(t, (d) =>
    d.has(1, PLUG).has(2, { name: 'Desk lamp', kind: 'light', told: { power: 'on' } }),
  );
  h.store.tx((x) => {
    h.house.edits.patchPart(x, prt(1), { runs: 'Heater' });
    h.house.edits.group(x, 'Evening', [prt(1), prt(2)]);
  });
  const [room] = h.view().rooms;
  const [group] = h.view().groups;
  const from = h.store.readTx((r) => events(r));
  purge(h, prt(1), room?.id ?? '', group?.id ?? '');
  assert.ok(h.store.readTx((r) => events(r)) > from, 'the apps read the house again');
  const part = h.part(1);
  assert.deepEqual(
    [part?.name, part?.runs, part?.class, part?.limits.heats],
    ['Plug', undefined, 'guarded', true],
  );
  assert.deepEqual([h.view().rooms, h.view().groups, part?.room], [[], [], undefined]);
  assert.equal(h.part(2)?.name, 'Desk lamp');
  // The program starts anew, and its devices say what they are called. The one that he did not name is told by that.
  h.store.tx((x) => x.prepare("UPDATE house_parts SET name = 'old' WHERE id = ?").run([prt(2)]));
  h.host.dies();
  await h.clock.advance(5_000);
  assert.deepEqual([h.part(1)?.name, h.part(2)?.name], ['Plug', 'Desk lamp']);

  // The rows of one act go with the card that says what came of it.
  assert.equal(h.says('turn off the desk lamp'), true);
  await h.clock.advance(10);
  assert.equal(acts(h.driver).length, 1);
  const card = h.last().id;
  const with_ = rowsOf(h, card);
  assert.equal(with_.length, 1);
  purge(h, ...with_);
  assert.equal(h.log_().filter((l) => l['card_id'] === card).length, 0);
});

test('house.purge: the late answer of a lamp whose row was purged is not taken for that of another lamp', async (t) => {
  const lamp = (name: string) => ({ name, kind: 'light', told: { power: 'off' } }) as const;
  const h = await chatHouse(t, (d) => d.has(1, lamp('Desk lamp')).has(2, lamp('Big lamp')));
  for (const n of [1, 2]) h.driver.answers.set(prt(n), () => new Promise(() => undefined));
  assert.equal(h.says('turn on the desk lamp'), true);
  await h.clock.advance(3_000);
  assert.equal(h.last().body.line, '“Desk lamp” did not answer.');
  const gone = rowsOf(h, h.last().id);
  const last = h.log_().at(-1)?.['id'];
  assert.deepEqual(gone, [`hlg:${Number(last)}`], 'it is the last row');
  purge(h, ...gone);

  assert.equal(h.says('turn on the big lamp'), true);
  await h.clock.advance(10);
  h.driver.tells(1, 'power', 'on');
  await h.clock.advance(10);
  assert.equal(h.last().body.line, '“Big lamp”: on, sent and not confirmed yet.');
  // What the desk lamp says now is a line of its own, and ends no act of anybody.
  const big = h.log_().findLast((l) => l['part_id'] === prt(2));
  assert.equal(big?.['result'], 'sent');
  h.driver.tells(2, 'power', 'on');
  await h.clock.advance(10);
  assert.equal(h.last().body.line, '“Big lamp”: on.');
});

test('house.known: each name he uses for a thing is one line in his own space, and its undo takes it back', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, { name: 'Floor lamp', kind: 'light', told: { power: 'on' } }));
  h.store.tx((x) => h.house.edits.alias(x, 'the tall one', prt(1)));
  const lines = (space: string) => h.store.readTx((r) => knownNames(r, { space, bot: null }));
  const [line, ...more] = lines('personal');
  assert.deepEqual([line?.text, more.length], ['By "tall one" you mean Floor lamp.', 0]);
  assert.deepEqual(line?.undo, { route: `PATCH /house/parts/${prt(1)}`, body: { notCalled: 'tall one' } });
  assert.deepEqual(lines('work'), [], 'the house is no matter of work');
  h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { notCalled: 'tall one' }));
  assert.deepEqual(lines('personal'), []);
  assert.equal(h.says('turn off the tall one'), false);
  // It is over already, and a name of nothing else is touched by it.
  h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { notCalled: 'tall one' }));
  assert.throws(
    () => h.store.tx((x) => h.house.edits.patchPart(x, prt(9), { notCalled: 'x' })),
    codeIs('not_found'),
  );
});

const events = (r: Reader): number =>
  Number(r.prepare("SELECT count(*) AS n FROM events WHERE type = 'house.changed'").get([])?.['n']);
