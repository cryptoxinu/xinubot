import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, HouseCard, Json } from '@xinu/proto';
import { FakeHousehold, type FakeSpeaker } from '../../../fakes/house/index.ts';
import { quietUntil } from '../../src/attention/quiet.ts';
import { type Aim, type Asked, Nears } from '../../src/house/nears.ts';
import { until } from '../support/model-lab.ts';
import { nearHere } from './support/near-here.ts';
import { act, now, withHouse } from './support/with-daemon.ts';

async function rooms(t: TestContext, original: 'alone' | 'study' | 'hall' = 'hall') {
  const { d, home } = await withHouse(t, [], nearHere());
  const speakers = new FakeHousehold();
  t.after(speakers.close);
  const kitchen = speakers.speaker('Kitchen');
  const hall = speakers.speaker('Hall');
  const study = speakers.speaker('Study');
  if (original === 'hall') speakers.joins(hall, kitchen);
  if (original === 'study') speakers.joins(kitchen, study);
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
  return { d, speakers, kitchen, hall, study, gate, exclude, tap, id };
}

for (const playback of ['unavailable', 'changing'])
  test(`daemon.speaker_dispatch: refresh keeps each room's sound when play is ${playback}`, async (t) => {
    const { d, speakers, kitchen, hall, id } = await rooms(t);
    kitchen.volume = 13;
    hall.volume = 27;
    hall.muted = true;
    if (playback === 'changing') kitchen.changing = 1;
    else {
      const answer = speakers.answer.bind(speakers);
      t.mock.method(speakers, 'answer', (ref: string, action: string, body: string) =>
        ref === kitchen.ref && action === 'GetTransportInfo'
          ? { status: 500, body: '<Fault><errorCode>701</errorCode></Fault>' }
          : answer(ref, action, body),
      );
    }
    await d.phone.change('POST', '/house/read', { part: id(kitchen) });
    const media = (s: FakeSpeaker) =>
      now(d)
        .parts.find((p) => p.id === id(s))
        ?.state.find((a) => a.ability === 'media')?.value;
    assert.deepEqual(media(kitchen), { volume: 13 });
    assert.deepEqual(media(hall), { volume: 27, muted: true });
  });

test('daemon.speaker_dispatch: a lower limit stops a queued SetVolume', async (t) => {
  const { d, kitchen, gate, tap, id } = await rooms(t);
  const path = `/house/parts/${id(kitchen)}`;
  // By night a bot may go half as far.
  const night = () => d.store.readTx((r) => quietUntil(r, d.host.clock.now())) !== null;
  for (let i = 0; i < 24 && night(); i++) d.setClock(60 * 60_000);
  assert.ok(!night());
  await d.phone.change('PATCH', path, { loudest: 40 });
  assert.equal((await tap({ volume: 28 }))?.result, 'confirmed');
  const house = d.host.port('house');
  // A bot by itself: the limit is for that one, and no hand of the owner ends at it.
  const louder = async () => {
    const targets = [{ part: id(kitchen), ability: 'media' as const, value: { step: 3 } }];
    return (await house.ended(d.store.tx((x) => house.start(x, targets, 'bot:gone'))))[0];
  };
  let queued = 0;
  gate.before = async (name) => {
    if (name !== 'SetVolume') return;
    queued++;
    await d.phone.change('PATCH', path, { loudest: 30 });
  };
  const answer = await louder();
  assert.equal(queued, 1);
  assert.equal(kitchen.volume, 28);
  assert.equal(answer?.result, 'refused');
  delete gate.before;
  assert.equal((await louder())?.result, 'confirmed');
  assert.equal(kitchen.volume, 30);
  assert.equal((await tap({ volume: 80 }))?.result, 'confirmed');
  assert.equal(kitchen.volume, 80, 'a number that they name counts as it is');
});

for (const lowered of [false, true])
  test(`daemon.speaker_dispatch: follower limit falls during Play, prior cut ${lowered}`, async (t) => {
    const { d, kitchen, hall, gate, tap, id } = await rooms(t);
    if (lowered) kitchen.volume = 80;
    hall.volume = 40;
    let queued = 0;
    gate.before = async (name) => {
      if (name !== 'Play') return;
      queued++;
      await d.phone.change('PATCH', `/house/parts/${id(hall)}`, { loudest: 30 });
    };
    const answer = await tap('playing');
    assert.equal(queued, 1);
    assert.equal(hall.lead, kitchen.ref);
    assert.deepEqual(
      kitchen.asked.filter((a) => a === 'Play' || a.startsWith('SetVolume')),
      lowered ? ['SetVolume 50'] : [],
    );
    assert.equal(answer?.result, lowered ? 'failed' : 'refused');
    if (lowered) assert.match(answer?.words ?? '', /turned down Kitchen/);
  });

test('daemon.speaker_dispatch: a limit cut after SetVolume leaves the speaker muted', async (t) => {
  const { d, kitchen, gate, tap, id } = await rooms(t);
  Object.assign(kitchen, { muted: true, volume: 27 });
  gate.before = async (name) => {
    if (name === 'SetMute') await d.phone.change('PATCH', `/house/parts/${id(kitchen)}`, { loudest: 30 });
  };
  const answer = await tap({ step: 3 });
  assert.deepEqual(
    kitchen.asked.filter((a) => a.startsWith('Set')),
    ['SetVolume 41'],
  );
  assert.equal(kitchen.muted, true);
  assert.equal(answer?.result, 'failed');
});

async function nightJoin(t: TestContext, original: 'alone' | 'study') {
  const h = await rooms(t, original);
  const { d, kitchen, hall, id, tap } = h;
  const own = kitchen.uri;
  const play = { part: id(hall), ability: 'media', value: 'playing', tTap: d.host.clock.now() };
  assert.equal((await act<HouseActAnswer>(d, play)).outcomes[0]?.result, 'confirmed');
  assert.equal((await tap({ volume: 40 }))?.result, 'confirmed');
  const threadId = await d.thread();
  const night = () => d.store.readTx((r) => quietUntil(r, d.host.clock.now())) !== null;
  for (let i = 0; i < 24 && !night(); i++) d.setClock(60 * 60_000);
  assert.ok(night());
  const targets = [{ part: id(kitchen), ability: 'media' as const, value: { with: id(hall) } }];
  const started = d.store.tx((x) => d.host.port('houseTalk').do(x, { threadId }, targets, 'rule:night'));
  const [join] = await d.host.port('house').ended(started);
  assert.equal(join?.result, 'confirmed', join?.words);
  assert.deepEqual([kitchen.lead, kitchen.volume], [hall.ref, 25]);
  const before = kitchen.asked.length;
  const [card] = d.rows("SELECT id FROM cards WHERE kind = 'house' AND thread_id = ?", threadId);
  const cardId = String(card?.['id']);
  const line = () => {
    const [row] = d.rows('SELECT body FROM cards WHERE id = ?', cardId);
    return (JSON.parse(String(row?.['body'])) as HouseCard).line;
  };
  const undo = async () => {
    await d.phone.change('POST', `/cards/${cardId}/answer`, {
      answer: { action: 'undo' },
      until: d.host.clock.now() + 60_000,
    });
    await until('Undo has a terminal answer', () => line() !== 'Setting it back.');
    return line();
  };
  return { ...h, own, before, undo };
}

async function rejoinDuringUndo(t: TestContext, staleSource: boolean) {
  const { speakers, kitchen, hall, gate, own, before, undo } = await nightJoin(t, 'alone');
  let restores = 0;
  gate.before = (name) => {
    if (name !== 'SetVolume') return;
    restores++;
    speakers.joins(kitchen, hall);
    if (staleSource) kitchen.uri = own;
  };
  const line = await undo();
  assert.equal(restores, 1);
  assert.deepEqual([kitchen.lead, hall.play, kitchen.volume], [hall.ref, 'PLAYING', 25], line);
  const writes = kitchen.asked.slice(before).filter((a) => a.startsWith('SetVolume'));
  assert.deepEqual(writes, []);
  assert.doesNotMatch(line, /Set back/);
}

test('daemon.speaker_dispatch: Kitchen rejoins playing Hall during the queued Undo restore', async (t) => {
  await rejoinDuringUndo(t, false);
});

test('daemon.speaker_dispatch: group contradicts a standalone source during Undo restore', async (t) => {
  await rejoinDuringUndo(t, true);
});

for (const change of ['regroup', 'source only', 'topology only', 'none'])
  test(`daemon.speaker_dispatch: Undo rejoins Study before restoring volume, ${change}`, async (t) => {
    const { speakers, kitchen, hall, study, gate, before, undo } = await nightJoin(t, 'study');
    const queued: string[] = [];
    gate.before = (action) => {
      if (action !== 'SetVolume') return;
      queued.push(kitchen.lead);
      if (change === 'regroup') speakers.joins(kitchen, hall);
      if (change === 'source only') kitchen.uri = `x-rincon:${hall.ref}`;
      if (change === 'topology only') kitchen.lead = hall.ref;
    };
    const line = await undo();
    assert.deepEqual(queued, [study.ref], line);
    const writes = kitchen.asked.slice(before).filter((a) => a.startsWith('SetVolume'));
    if (change === 'none') {
      assert.deepEqual(writes, ['SetVolume 40'], line);
      assert.deepEqual([kitchen.lead, kitchen.volume], [study.ref, 40]);
      assert.match(line, /^Set back as (it was|last heard)\./);
    } else {
      assert.deepEqual(writes, [], line);
      assert.equal(kitchen.volume, 25);
      assert.doesNotMatch(line, /Set back/);
    }
  });

for (const write of ['SetVolume', 'SetMute'])
  test(`daemon.speaker_dispatch: Study disputes the shared leader before Undo ${write}`, async (t) => {
    const { speakers, kitchen, hall, study, gate, before, undo } = await nightJoin(t, 'study');
    kitchen.muted = true;
    const source = study.uri;
    gate.before = (action) => {
      if (action !== write) return;
      speakers.joins(kitchen, hall);
      // Both are listed under Hall, but only Kitchen says that it plays along.
      study.lead = hall.ref;
    };
    const line = await undo();
    assert.deepEqual([kitchen.lead, study.lead, study.uri], [hall.ref, hall.ref, source]);
    const writes = kitchen.asked.slice(before).filter((a) => /^Set(Volume|Mute)/.test(a));
    assert.deepEqual(writes, write === 'SetVolume' ? [] : ['SetVolume 40'], line);
    assert.equal(kitchen.muted, true);
    assert.doesNotMatch(line, /Set back/);
  });

test('daemon.speaker_dispatch: Study changes its source alone before the queued restore', async (t) => {
  const { kitchen, hall, study, gate, before, undo } = await nightJoin(t, 'study');
  gate.before = (action) => {
    if (action === 'SetVolume') study.uri = `x-rincon:${hall.ref}`;
  };
  const line = await undo();
  assert.equal(study.uri, `x-rincon:${hall.ref}`);
  assert.equal(kitchen.asked.slice(before).includes('SetVolume 40'), false, line);
  assert.doesNotMatch(line, /Set back/);
});

for (const kind of ['Undo', 'manual'])
  test(`daemon.speaker_dispatch: outside volume change before ${kind} unmute`, async (t) => {
    const h = kind === 'Undo' ? await nightJoin(t, 'study') : { ...(await rooms(t)), undo: undefined };
    const { kitchen, gate } = h;
    const before = kitchen.asked.length;
    kitchen.muted = true;
    gate.before = (action) => {
      if (action !== 'SetMute') return;
      assert.equal(kitchen.volume, 40);
      kitchen.volume = 80;
    };
    const result = h.undo === undefined ? (await h.tap({ volume: 40 }))?.result : await h.undo();
    assert.equal(kitchen.volume, 80);
    assert.deepEqual(
      kitchen.asked.slice(before).filter((a) => /^Set(Volume|Mute)/.test(a)),
      ['SetVolume 40'],
    );
    assert.equal(kitchen.muted, true);
    if (kind === 'Undo') assert.doesNotMatch(result ?? '', /Set back/);
    else assert.equal(result, 'failed');
  });

test('daemon.speaker_dispatch: Undo rejoins Study but regroups before unmuting', async (t) => {
  const { speakers, kitchen, hall, study, gate, before, undo } = await nightJoin(t, 'study');
  kitchen.muted = true;
  gate.before = (action) => {
    if (action === 'SetMute') speakers.joins(kitchen, hall);
  };
  const line = await undo();
  assert.ok(kitchen.asked.slice(before).includes(`SetAVTransportURI x-rincon:${study.ref}`));
  assert.deepEqual([kitchen.lead, kitchen.volume, kitchen.muted], [hall.ref, 40, true], line);
  assert.equal(kitchen.asked.slice(before).includes('SetMute 0'), false);
  assert.doesNotMatch(line, /Set back/);
});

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

test('daemon.speaker_dispatch: a loud room that joins during rediscovery for Play is turned down before the music starts', async (t) => {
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
    ['SetVolume 50', 'Play'],
  );
  assert.deepEqual([answer?.result, study.volume], ['confirmed', 50]);
  assert.equal(answer?.words, 'Kitchen speaker and Study speaker turned down to 50.');
});

test('daemon.speaker_dispatch: a follower swaps sides during a queued join, and the join goes on', async (t) => {
  const { speakers, kitchen, hall, study, gate, tap, id } = await rooms(t);
  gate.before = (name) => {
    if (name === 'SetAVTransportURI') speakers.joins(hall, study);
  };
  const answer = await tap({ with: id(study) });
  assert.equal(hall.lead, study.ref);
  assert.deepEqual([answer?.result, kitchen.lead], ['confirmed', study.ref]);
});

test('daemon.speaker_dispatch: a room that joins while a skip waits leaves it one skip', async (t) => {
  const { speakers, kitchen, study, gate, tap } = await rooms(t);
  kitchen.play = 'PLAYING';
  gate.before = (name) => {
    if (name === 'Next' && study.lead !== kitchen.ref) speakers.joins(study, kitchen);
  };
  const answer = await tap('next');
  assert.deepEqual([answer?.result, study.lead], ['confirmed', kitchen.ref]);
  assert.deepEqual([kitchen.at, kitchen.asked.filter((a) => a === 'Next').length], [1, 1]);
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
