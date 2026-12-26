import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HouseView } from '@xinu/proto';
import { fakeHouse, prt } from './support/fake-house.ts';

/**
 * Every way in which a lock, a garage door and the program of the house can stand together (R-537). None of the words
 * claims more than the things themselves have said last. The apps are held against the same table
 * (`CertaintyTests.noSurfaceClaimsMoreThanTheThingsSaid`): their head line says what the line of the house says.
 * `XINU_WRITE_FIXTURES=1 node --test daemon/test/house/table.test.ts` writes it anew.
 */
const FILE = join(import.meta.dirname, '../../../proto/fixtures/house-table.json');

const LOCKS = ['locked', 'unlocked', 'jammed', 'doesnt_know', 'never_heard', 'silent'] as const;
const GARAGES = ['closed', 'open', 'moving', 'not_known'] as const;
const PROGRAMS = ['up', 'gone', 'starting'] as const;
type Lock = (typeof LOCKS)[number];
type Garage = (typeof GARAGES)[number];
type Program = (typeof PROGRAMS)[number];

const COVER = {
  closed: { position: 0, moving: false },
  open: { position: 100, moving: false },
  moving: { position: 40, moving: true },
  not_known: null,
} as const;

async function house(t: TestContext, lock: Lock, garage: Garage) {
  const h = await fakeHouse(t, {
    named: true,
    has: (d) =>
      d
        .has(1, { name: 'Front door', kind: 'lock', told: { lock: 'locked' } })
        .has(2, { name: 'Garage door', kind: 'garage', told: { cover: COVER.closed } })
        .has(3, { name: 'Lamp', kind: 'light', told: { power: 'on' } }),
  });
  await h.clock.advance(60_000);
  if (lock === 'unlocked' || lock === 'jammed') h.driver.tells(1, 'lock', lock);
  if (lock === 'doesnt_know') h.driver.tells(1, 'lock', null);
  if (lock === 'never_heard')
    h.store.tx((x) => x.prepare('DELETE FROM house_state WHERE part_id = ?').run([prt(1)]));
  if (lock === 'silent') h.driver.isNow(1, 'no_answer');
  if (garage !== 'closed') h.driver.tells(2, 'cover', COVER[garage]);
  await h.clock.advance(60_000);
  return h;
}

/** What the house says in each of the three, one after the other. */
async function views(t: TestContext, lock: Lock, garage: Garage): Promise<Record<Program, HouseView>> {
  const h = await house(t, lock, garage);
  const up = h.view();
  h.host.isBroken = true;
  h.host.dies();
  await h.clock.advance(10_000);
  const gone = h.view();
  // A daemon that has just begun, and its program is on its way.
  const again = h.make();
  const starting = h.store.readTx((r) => again.view(r));
  await again.end();
  return { up, gone, starting };
}

test('house.table: no word of the house claims more than the things have said last', async (t) => {
  const table: { lock: Lock; garage: Garage; program: Program; view: HouseView }[] = [];
  for (const lock of LOCKS)
    for (const garage of GARAGES)
      await t.test(`${lock}, ${garage}`, async (own) => {
        const all = await views(own, lock, garage);
        for (const program of PROGRAMS) table.push({ lock, garage, program, view: all[program] });
      });
  assert.equal(table.length, LOCKS.length * GARAGES.length * PROGRAMS.length);
  for (const { lock, garage, program, view } of table) {
    const at = `${lock}, ${garage}, ${program}: ${view.line}`;
    const [door, gate, lamp] = view.parts;
    const isUp = program === 'up';
    const isOfNow = (reach?: string): boolean => reach === 'ok';
    assert.equal(isOfNow(door?.reach), isUp && ['locked', 'unlocked', 'jammed'].includes(lock), at);
    assert.equal(isOfNow(gate?.reach), isUp && garage !== 'not_known', at);
    if (program === 'gone') assert.equal(lamp?.reach, 'lost', at);
    // "Locked" stands there only when the lock and everything beside it is shut by its own word.
    const isShut = isUp && lock === 'locked' && garage === 'closed';
    assert.equal(/\blocked\b/.test(view.line), isShut, at);
    assert.doesNotMatch(view.line, /closed/i, at);
    if (!isUp) continue;
    // And what is not in order is named.
    if (lock !== 'locked') assert.match(view.line, /[Ff]ront door/, at);
    if (garage !== 'closed') assert.match(view.line, /[Gg]arage door/, at);
  }
  const plain = `[\n${table.map((c) => `  ${JSON.stringify(c)}`).join(',\n')}\n]\n`;
  if (process.env['XINU_WRITE_FIXTURES'] === '1') writeFileSync(FILE, plain);
  assert.equal(plain, readFileSync(FILE, 'utf8'));
});
