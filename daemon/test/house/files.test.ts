import assert from 'node:assert/strict';
import { readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Paired } from '@xinu/proto/house';
import { KeptFile } from '../../src/house/local/kept.ts';
import { tempRoot } from '../support/temp-store.ts';
import { fakeHouse, prt } from './support/fake-house.ts';
import { runningHouse } from './support/program.ts';

const partOf = (p: Paired | undefined) => p?.devices[0]?.parts[0]?.id ?? prt(0);

test('house.files: a file that is cut off is taken from the copy before it, and is whole again after', (t) => {
  const dir = tempRoot(t);
  const file = (): KeptFile => new KeptFile(dir, 'x.json');
  const read = () => file().read((text) => JSON.parse(text) as number);
  assert.deepEqual(read(), { value: null, found: 'whole' }, 'never there');
  const one = file();
  one.write('1');
  one.write('2');
  assert.deepEqual(read(), { value: 2, found: 'whole' });
  truncateSync(join(dir, 'x.json'));
  assert.deepEqual(read(), { value: 1, found: 'copy' });
  // What is written next does not put the damaged one where the good copy is.
  const two = file();
  two.read((text) => JSON.parse(text) as number);
  two.write('3');
  truncateSync(join(dir, 'x.json'));
  assert.deepEqual(read(), { value: 1, found: 'copy' });
  truncateSync(join(dir, 'x.json.last'));
  assert.deepEqual(read(), { value: null, found: 'gone' });
  two.remove();
  assert.deepEqual([read(), readdirSync(dir)], [{ value: null, found: 'whole' }, []]);
});

test('house.files: emptied files stop neither the program nor its devices while there is a copy', async (t) => {
  const r = await runningHouse(t);
  const [a, b] = [await r.house.lamp('One'), await r.house.lamp('Two')];
  const one = partOf(await r.ask('pair', { proof: { code: a.code } }));
  await r.ask('pair', { proof: { code: b.code } });
  await r.restart(() => {
    for (const name of ['things.json', 'matter.json']) truncateSync(join(r.dir, name));
  });
  const { paired, damaged } = await r.ask('describe', {});
  assert.equal(damaged, 'copy');
  assert.ok(paired.some((p) => p.devices.some((d) => d.parts.some((x) => x.id === one))));
  const act = { part: one, ability: 'power', value: 'on', deadlineMs: 5_000 } as const;
  assert.equal((await r.ask('act', act)).result, 'confirmed');
  await r.restart();
  assert.equal((await r.ask('describe', {})).damaged, undefined, 'it is said once');
});

test('house.files: with nothing left it starts all the same, says so, and a device can be added again', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  const before = partOf(await r.ask('pair', { proof: { code: lamp.code } }));
  await r.restart(() => {
    for (const name of readdirSync(r.dir)) writeFileSync(join(r.dir, name), '{"cut');
  });
  const { paired, damaged } = await r.ask('describe', {});
  assert.deepEqual([paired, damaged], [[], 'gone']);
  assert.doesNotMatch(r.log.said.join('\n'), /house\.driver_failed/);
  const other = await r.house.lamp('Other');
  const again = partOf(await r.ask('pair', { proof: { code: other.code } }));
  assert.notEqual(again, before);
  assert.match(readFileSync(join(r.dir, 'things.json'), 'utf8'), /prt_/);
});

test('house.files: the owner is told of a damaged file in words, once, and not of an empty house', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Lamp', kind: 'light', told: { power: 'on' } }),
  });
  h.store.tx((x) =>
    x
      .prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
         VALUES (?, 'main', 'personal', 'A thread', 1, '{"private":false,"untrusted":false,"spaces":[]}', '[]', 1)`,
      )
      .run([`thr_${'0'.repeat(25)}1`]),
  );
  const lines = () =>
    h.store
      .readTx((r) => r.prepare('SELECT body FROM cards').all([]))
      .map((c) => (JSON.parse(String(c['body'])) as { line: string }).line);
  h.driver.damaged = 'gone';
  h.host.dies();
  await h.clock.advance(2_000);
  assert.deepEqual(lines(), [
    'A file of the house was damaged. What you added before can no longer be reached from here: remove it and add it again.',
  ]);
  h.driver.damaged = undefined;
  h.host.dies();
  await h.clock.advance(2_000);
  assert.equal(lines().length, 1);
});
