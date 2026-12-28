import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, Json } from '@xinu/proto';
import { FakeHousehold, type FakeSpeaker } from '../../../fakes/house/index.ts';
import type { NearQuestion } from '../../src/house/accounts.ts';
import { PlayerSaidNo } from '../../src/house/makers/sonos/player.ts';
import { ByNear } from '../../src/house/near-way.ts';
import { until } from '../support/model-lab.ts';
import { fakeHouse, prt } from './support/fake-house.ts';
import { nearHere } from './support/near-here.ts';
import { act, now, withHouse } from './support/with-daemon.ts';

/** The phone talks to the daemon. Only the speakers' answers are scripted. */
async function rooms(t: TestContext, together: boolean) {
  const { d, home } = await withHouse(t, [], nearHere());
  const speakers = new FakeHousehold();
  t.after(speakers.close);
  const kitchen = speakers.speaker('Kitchen', { play: 'PLAYING' });
  kitchen.tracks.push({ title: 'Third song' }, { title: 'Fourth song' });
  const bath = speakers.speaker('Bath');
  if (together) speakers.joins(bath, kitchen);
  const gate = { before: (_action: string): Promise<void> => Promise.resolve() };
  t.mock.method(ByNear.prototype, 'ask', async (thing: string, { soap }: NearQuestion) => {
    const action = /#(\w+)"$/.exec(soap?.action ?? '')?.[1] ?? '';
    await gate.before(action);
    return speakers.answer(thing.slice('sonos:'.length), action, soap?.body ?? '');
  });
  for (const s of speakers.speakers) home.others.add(await speakers.on(s));
  const house = d.host.port('house');
  await house.find();
  const candidate = `sonos:${kitchen.ref}`;
  await until('the kitchen is heard', () => now(d).candidates.some((c) => c.key === candidate));
  await d.phone.change('POST', '/house/pair', { candidate, proof: {} });
  await until('both rooms are here', () => now(d).parts.length === 2);
  const part = (s: FakeSpeaker) => now(d).parts.find((p) => p.name.startsWith(s.name)) ?? assert.fail(s.name);
  const tap = (s: FakeSpeaker, value: Json, tTap = Date.now()) =>
    act<HouseActAnswer>(d, { part: part(s).id, ability: 'media', value, tTap });
  return { d, house, kitchen, bath, gate, part, tap };
}

test('daemon.speaker_requests: the title after Next survives a refused volume without confirming it', async (t) => {
  const { kitchen, gate, part, tap } = await rooms(t, false);
  const next = Promise.withResolvers<void>();
  let skipping = false;
  gate.before = async (action) => {
    if (action === 'Next') {
      skipping = true;
      await next.promise;
    }
    if (action === 'SetVolume') throw new PlayerSaidNo(701);
  };
  const first = tap(kitchen, 'next');
  await until('Next is under way', () => skipping);
  const volume = tap(kitchen, { volume: 21 });
  const media = () => part(kitchen).state.find((s) => s.ability === 'media');
  await until('the tile assumes 21', () => (media()?.value as { volume: number }).volume === 21);
  next.resolve();
  const answers = await Promise.all([first, volume]);
  assert.deepEqual(
    answers.map((a) => a.outcomes[0]?.result),
    ['confirmed', 'refused'],
  );
  const state = media()?.value as { title: string; volume: number };
  assert.deepEqual([state.title, state.volume, media()?.source], ['Second song', 20, 'set']);
});

test('daemon.speaker_requests: two rooms tapped independently skip twice and a single group tap skips once', async (t) => {
  const { d, house, kitchen, bath, part, tap } = await rooms(t, true);
  const at = Date.now();
  const answers = await Promise.all([tap(kitchen, 'next', at), tap(bath, 'next', at)]);
  assert.deepEqual(
    answers.map((a) => a.outcomes[0]?.result),
    ['confirmed', 'confirmed'],
  );
  assert.equal(kitchen.at, 2);
  const members = [part(kitchen).id, part(bath).id];
  const { id: group } = d.store.tx((x) => house.edits.group(x, 'Downstairs', members));
  const both = await act<HouseActAnswer>(d, { group, ability: 'media', value: 'next', tTap: at });
  assert.deepEqual(
    both.outcomes.map((a) => a.result),
    ['confirmed', 'confirmed'],
  );
  assert.equal(kitchen.at, 3);
  assert.equal(kitchen.asked.filter((a) => a === 'Next').length, 3);
});

async function speaker(t: TestContext) {
  const h = await fakeHouse(t, {
    has: (d) =>
      d.has(1, {
        name: 'Kitchen speaker',
        kind: 'speaker',
        limits: { plays: ['next', 'step'] },
        told: { media: { play: 'paused', volume: 20 } },
      }),
  });
  const at = h.clock.now();
  const tap = async (value: Json, offset: number) => {
    const target = { part: prt(1), ability: 'media' as const, value };
    const started = h.store.tx((x) => h.house.start(x, [target], 'you:dev_1', at + offset));
    await h.clock.advance(20);
    return (await h.house.ended(started))[0]?.result;
  };
  return { tap, asked: h.driver.asked };
}

for (const value of ['next', { step: 1 }]) {
  test(`house.speaker_requests: both ${JSON.stringify(value)} taps count in reverse order`, async (t) => {
    const { tap, asked } = await speaker(t);
    assert.equal(await tap(value, 0), 'confirmed');
    assert.equal(await tap(value, -100), 'confirmed');
    assert.deepEqual(asked, Array<string>(2).fill(`act media ${JSON.stringify(value)}`));
  });
}

test('house.speaker_requests: only a newer wish of the same kind replaces a late tap', async (t) => {
  const { tap } = await speaker(t);
  assert.equal(await tap('paused', 0), 'confirmed');
  assert.equal(await tap({ volume: 30 }, -100), 'confirmed');
  assert.equal(await tap('next', 50), 'confirmed');
  assert.equal(await tap('playing', -200), 'replaced');
  assert.equal(await tap({ volume: 10 }, -200), 'replaced');
});
