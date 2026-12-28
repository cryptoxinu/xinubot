import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, Json } from '@xinu/proto';
import { FakeHousehold, type FakeSpeaker } from '../../../fakes/house/index.ts';
import { type Aim, type Asked, Nears } from '../../src/house/nears.ts';
import { until } from '../support/model-lab.ts';
import { nearHere } from './support/near-here.ts';
import { act, now, withHouse } from './support/with-daemon.ts';

async function rooms(t: TestContext) {
  const { d, home } = await withHouse(t, [], nearHere());
  const speakers = new FakeHousehold();
  t.after(speakers.close);
  const kitchen = speakers.speaker('Kitchen');
  const hall = speakers.speaker('Hall');
  const study = speakers.speaker('Study');
  speakers.joins(hall, kitchen);
  for (const s of speakers.speakers) home.others.add(await speakers.on(s));
  await d.host.port('house').find();
  const candidate = `sonos:${kitchen.ref}`;
  await until('the kitchen is heard', () => now(d).candidates.some((c) => c.key === candidate));
  await d.phone.change('POST', '/house/pair', { candidate, proof: {} });
  await until('all three rooms are here', () => now(d).parts.length === 3);

  // ByNear has queued the request. Let the phone change the mark before the process writes its line.
  const ask = Object.getOwnPropertyDescriptor(Nears.prototype, 'ask')?.value as Nears['ask'];
  const gate: { before?: (action: string) => void | Promise<void>; again?: string } = {};
  t.mock.method(Nears.prototype, 'ask', async function (this: Nears, key: string, aim: Aim, q: Asked) {
    const soap = q.headers.find(([name]) => name === 'soapaction')?.[1];
    const action = /#(\w+)"$/.exec(soap ?? '')?.[1];
    if (action !== undefined && action === gate.again) {
      delete gate.again;
      return 'again' as const;
    }
    if (action !== undefined) await gate.before?.(action);
    return ask.call(this, key, aim, q);
  });
  const exclude = (s: FakeSpeaker) =>
    d.phone.change('PATCH', `/house/candidates/${encodeURIComponent(`sonos:${s.ref}`)}`, { notMine: true });
  const id = (s: FakeSpeaker) =>
    now(d).parts.find((p) => p.name.startsWith(s.name))?.id ?? assert.fail(s.name);
  let tTap = d.host.clock.now();
  const tap = async (value: Json) => {
    const part = id(kitchen);
    const answer = await act<HouseActAnswer>(d, { part, ability: 'media', value, tTap: ++tTap });
    return answer.outcomes[0];
  };
  return { speakers, kitchen, hall, study, gate, exclude, tap, id };
}

for (const [value, action] of [
  ['next', 'Next'],
  ['paused', 'Pause'],
  ['radio', 'SetAVTransportURI'],
  ['alone', 'BecomeCoordinatorOfStandaloneGroup'],
  ['playing', 'SetVolume'],
] as const)
  test(`daemon.speaker_dispatch: an excluded room joins before queued ${action}`, async (t) => {
    const { speakers, kitchen, study, gate, exclude, tap } = await rooms(t);
    await exclude(study);
    if (value === 'paused' || value === 'next') kitchen.play = 'PLAYING';
    if (action === 'SetVolume') kitchen.volume = 80;
    let queued = 0;
    gate.before = (name) => {
      if (name !== action) return;
      queued++;
      speakers.joins(study, kitchen);
    };
    const answer = await tap(value);
    assert.equal(queued, 1);
    assert.deepEqual(
      kitchen.asked.filter((a) => a.startsWith(action) || a === 'Play'),
      [],
    );
    assert.equal(answer?.result, 'refused');
    assert.match(answer.words ?? '', /Not mine/);
  });

test('daemon.speaker_dispatch: an unchecked loud room joins during rediscovery for Play', async (t) => {
  const { speakers, kitchen, hall, study, gate, tap } = await rooms(t);
  speakers.parts(hall);
  study.volume = 90;
  kitchen.volume = 80;
  gate.again = 'Play';
  gate.before = (name) => {
    if (name === 'Play') speakers.joins(study, kitchen);
  };
  const answer = await tap('playing');
  assert.equal(study.lead, kitchen.ref);
  assert.deepEqual(
    kitchen.asked.filter((a) => a.startsWith('SetVolume') || a === 'Play'),
    ['SetVolume 50'],
  );
  assert.equal(study.volume, 90);
  assert.equal(answer?.result, 'failed');
  assert.match(answer.words ?? '', /group changed/);
  assert.match(answer.words ?? '', /turned down Kitchen/);
});

test('daemon.speaker_dispatch: a follower swaps sides during a queued join', async (t) => {
  const { speakers, kitchen, hall, study, gate, tap, id } = await rooms(t);
  gate.before = (name) => {
    if (name === 'SetAVTransportURI') speakers.joins(hall, study);
  };
  const answer = await tap({ with: id(study) });
  assert.equal(hall.lead, study.ref);
  assert.equal(
    kitchen.asked.some((a) => a.startsWith('SetAVTransportURI')),
    false,
  );
  assert.equal(answer?.result, 'refused');
  assert.match(answer.words ?? '', /group changed/);
});

test('daemon.speaker_dispatch: a failed group read stops the queued skip without retrying', async (t) => {
  const { speakers, kitchen, gate, tap } = await rooms(t);
  const answer = speakers.answer.bind(speakers);
  let queued = 0;
  let reads = 0;
  gate.before = (name) => {
    if (name === 'Next') queued++;
  };
  t.mock.method(speakers, 'answer', (ref: string, name: string, body: string) => {
    if (queued && ref === kitchen.ref && name === 'GetZoneGroupState') {
      reads++;
      return { status: 500, body: '<Fault><errorCode>800</errorCode></Fault>' };
    }
    return answer(ref, name, body);
  });
  const outcome = await tap('next');
  assert.equal(kitchen.asked.includes('Next'), false);
  assert.equal(outcome?.result, 'refused');
  assert.deepEqual([queued, reads], [1, 1]);
});

for (const [value, action] of [
  ['playing', 'Play'],
  ['paused', 'Pause'],
  ['next', 'Next'],
  ['radio', 'SetAVTransportURI'],
  ['alone', 'BecomeCoordinatorOfStandaloneGroup'],
] as const)
  test(`daemon.speaker_dispatch: excluding a follower stops a queued ${action}`, async (t) => {
    const { kitchen, hall, gate, exclude, tap } = await rooms(t);
    if (value === 'paused' || value === 'next') kitchen.play = 'PLAYING';
    const release = Promise.withResolvers<void>();
    let waiting = false;
    gate.before = async (name) => {
      if (name !== action) return;
      waiting = true;
      await release.promise;
    };
    const pending = tap(value);
    try {
      await until(`${action} waits for dispatch`, () => waiting);
      await exclude(hall);
    } finally {
      release.resolve();
    }
    const answer = await pending;
    assert.deepEqual(
      kitchen.asked.filter((a) => a.startsWith(action)),
      [],
    );
    assert.equal(answer?.result, 'refused');
    assert.match(answer.words ?? '', /Not mine/);
    assert.equal((await tap({ volume: 17 }))?.result, 'confirmed');
    assert.equal(kitchen.volume, 17);
  });

test('daemon.speaker_dispatch: Next checks the whole group before lowering the leader', async (t) => {
  const { kitchen, hall, gate, exclude, tap } = await rooms(t);
  kitchen.play = 'PAUSED_PLAYBACK';
  kitchen.volume = 80;
  let checked = false;
  gate.before = async (action) => {
    if (action !== 'SetVolume') return;
    await exclude(hall);
    checked = true;
  };
  const answer = await tap('next');
  assert.ok(checked);
  assert.deepEqual(
    kitchen.asked.filter((a) => a === 'Next' || a.startsWith('SetVolume')),
    [],
  );
  assert.equal(kitchen.volume, 80);
  assert.match(answer?.words ?? '', /Not mine/);
});

test('daemon.speaker_dispatch: a mark outside the group allows Next after a fresh lookup', async (t) => {
  const { kitchen, study, gate, exclude, tap } = await rooms(t);
  let changed = false;
  gate.again = 'Next';
  gate.before = async (action) => {
    if (action !== 'Next') return;
    await exclude(study);
    changed = true;
  };
  assert.equal((await tap('next'))?.result, 'confirmed');
  assert.ok(changed);
  assert.deepEqual(
    kitchen.asked.filter((a) => a === 'Next'),
    ['Next'],
  );
  assert.equal(kitchen.at, 1);
});

test('daemon.speaker_dispatch: a queued join still checks the room being left', async (t) => {
  const { kitchen, hall, study, gate, exclude, tap, id } = await rooms(t);
  gate.before = async (action) => {
    if (action === 'SetAVTransportURI') await exclude(hall);
  };
  const answer = await tap({ with: id(study) });
  assert.deepEqual(
    kitchen.asked.filter((a) => a.startsWith('SetAVTransportURI')),
    [],
  );
  assert.equal(answer?.result, 'refused');
  assert.match(answer.words ?? '', /Not mine/);
});

test('daemon.speaker_dispatch: a fresh lookup keeps the check and an earlier reduction', async (t) => {
  const { kitchen, hall, gate, exclude, tap } = await rooms(t);
  kitchen.volume = 80;
  gate.again = 'Play';
  gate.before = async (action) => {
    if (action === 'Play') await exclude(hall);
  };
  const answer = await tap('playing');
  assert.deepEqual(
    kitchen.asked.filter((a) => a === 'Play' || a.startsWith('SetVolume')),
    ['SetVolume 50'],
  );
  assert.equal(answer?.result, 'failed');
  assert.match(answer.words ?? '', /Not mine/);
  assert.match(answer.words ?? '', /turned down Kitchen/);
});
