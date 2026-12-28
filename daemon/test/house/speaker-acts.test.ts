import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { HouseActAnswer } from '@xinu/proto';
import { FakeHousehold } from '../../../fakes/house/index.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';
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

    // The route and act arm their timers before the maker is asked. Give the speaker its own real
    // timers for checking a skip, then deliver the answer after four seconds or after the act expired.
    const accounts = d.host.port('house').accounts ?? assert.fail('no maker accounts');
    const send = accounts.act.bind(accounts);
    const clock = new FakeClock();
    const timers = t.mock.method(d.host.clock, 'setTimer', clock.setTimer.bind(clock));
    t.mock.method(accounts, 'act', async (...args: Parameters<typeof send>) => {
      timers.mock.restore();
      const reply = await send(...args);
      await clock.advance(result === 'no_answer' ? 6_100 : 4_000);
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
