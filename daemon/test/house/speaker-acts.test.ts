import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { HouseActAnswer } from '@xinu/proto';
import { FakeHousehold } from '../../../fakes/house/index.ts';
import { ByNear } from '../../src/house/near-way.ts';
import { settle } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import { nearHere } from './support/near-here.ts';
import { act, now, pair, withHouse } from './support/with-daemon.ts';

for (const result of ['confirmed', 'refused', 'no_answer'] as const)
  test(`daemon.house_speakers: the phone hears ${result} for a slow Next tap`, async (t) => {
    const { d, home } = await withHouse(t, [], nearHere());
    const sonos = new FakeHousehold();
    t.after(sonos.close);
    // The last title has no next one.
    const speaker = sonos.speaker('Kitchen', { play: 'PLAYING', at: result === 'refused' ? 1 : 0 });
    home.others.add(await sonos.on(speaker));
    const candidate = `sonos:${speaker.ref}`;
    await d.host.port('house').find();
    await until('the speaker is heard', () => now(d).candidates.some((c) => c.key === candidate));
    const added = await d.phone.change('POST', '/house/pair', { candidate, proof: {} });
    assert.equal(added['state'], 'added');
    const [part] = now(d).parts;
    assert.ok(part);

    // Hold the reply from the simulated speaker across the usual three-second wait. In the last case
    // even the speaker's six seconds run out before its reply arrives.
    const ask = ByNear.prototype.ask;
    t.mock.method(ByNear.prototype, 'ask', async function (this: ByNear, ...args: Parameters<typeof ask>) {
      const reply = await ask.call(this, ...args);
      if (args[2] === 'act') {
        await d.waited(4_000);
        await settle();
        if (result === 'no_answer') await d.waited(2_100);
      }
      return reply;
    });
    const tap = { clientOpId: randomUUID(), part: part.id, ability: 'media', value: 'next' };
    const answer = await act<HouseActAnswer>(d, tap);
    const code = { confirmed: undefined, refused: 'house_refused', no_answer: 'house_no_answer' };
    assert.equal(answer.outcomes[0]?.result, result);
    assert.equal(answer.code, code[result]);
    assert.deepEqual(await act(d, tap), answer);
    assert.equal(speaker.asked.filter((a) => a === 'Next').length, 1);
  });

test('daemon.house_speakers: the phone still hears that a slow lock is on its way', async (t) => {
  const { d, home } = await withHouse(t);
  const door = await home.lock('Front door');
  door.way = 'stays';
  assert.equal((await pair(d, door.code)).state, 'added');
  const [part] = now(d).parts;
  assert.ok(part);
  const tap = act<HouseActAnswer>(d, { part: part.id, ability: 'lock', value: 'locked' });
  await until('the lock is asked', () => d.host.port('house').acts.isAsked(part.id, 'lock'));
  await d.waited(3_200);
  await settle();
  await d.waited(3_000);
  const [outcome] = (await tap).outcomes;
  assert.equal(outcome?.result, 'sent');
  assert.ok(outcome.at <= d.host.clock.now() - 3_000, 'the answer was already on its way at 3.2 seconds');
});
