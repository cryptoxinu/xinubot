import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseActAnswer, HouseSceneAnswer, HouseView, JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import { act, now, pair, view, withHouse } from './support/with-daemon.ts';

/** What `Client.atHome` of the apps sends: the house is read, and the act has the time of the server that stood in it. */
async function outside(
  d: Parameters<typeof view>[0],
  body: JsonObject,
): Promise<{ house: HouseView; answer: HouseActAnswer }> {
  const house = await view(d);
  const answer = await act<HouseActAnswer>(d, { ...body, tTap: house.asOf, until: house.asOf + 5_000 });
  return { house, answer };
}
const results = (a: HouseActAnswer): string[] => a.outcomes.map((o) => o.result);

test('daemon.house_outside: a control asks as a tile does, may lock, and unlocks nothing', async (t) => {
  const { d, home } = await withHouse(t);
  const lamp = await home.lamp('Desk lamp');
  const lock = await home.lock('Front door');
  for (const { code } of [lamp, lock]) assert.equal((await pair(d, code)).state, 'added');
  const id = (name: string): string => now(d).parts.find((p) => p.name === name)?.id ?? '';

  // The lamp of a control, and after it the scene of another.
  const on = await outside(d, { part: id('Desk lamp'), ability: 'power', value: 'on' });
  assert.deepEqual(results(on.answer), ['confirmed']);
  assert.equal(lamp.is('onOff')['onOff'], true);
  const { group } = (await d.phone.change('POST', '/house/scenes', {
    name: 'Reading',
  })) as unknown as HouseSceneAnswer;
  await outside(d, { part: id('Desk lamp'), ability: 'power', value: 'off' });
  const scene = await outside(d, { group: group.id, ability: 'power', value: 'on' });
  assert.ok(results(scene.answer).every((r) => r === 'confirmed'));
  assert.equal(lamp.is('onOff')['onOff'], true);

  // What the widget draws is the house that Rooms reads: one answer, with nothing made for the widget alone.
  const drawn = await view(d);
  assert.deepEqual(drawn.parts, now(d).parts);
  assert.deepEqual(
    drawn.groups.map((g) => [g.name, g.kind]),
    [['Reading', 'scene']],
  );

  // Locking is asked for without a signature. Unlocking is refused here, whatever an intent of the phone would send.
  const locks = await outside(d, { part: id('Front door'), ability: 'lock', value: 'locked' });
  assert.ok(['sent', 'confirmed'].includes(results(locks.answer)[0] ?? ''));
  await until('it is locked', () => lock.is('doorLock')['lockState'] === 1);
  const opens = await outside(d, { part: id('Front door'), ability: 'lock', value: 'unlocked' });
  assert.deepEqual(results(opens.answer), ['refused']);
  assert.equal(opens.answer.code, 'house_refused');
  assert.equal(lock.is('doorLock')['lockState'], 1);
  // No scene takes the lock in, so none that a shortcut sets can hold it.
  assert.deepEqual(
    group.members.map((m) => m.part),
    [id('Desk lamp')],
  );

  // A tap that was held up on its way does nothing any more.
  const { asOf } = await view(d);
  await assert.rejects(
    act(d, {
      part: id('Desk lamp'),
      ability: 'power',
      value: 'off',
      tTap: asOf - 9_000,
      until: asOf - 4_000,
    }),
    /house_too_late/,
  );
  assert.equal(lamp.is('onOff')['onOff'], true);
});
