import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateHouseActOutcome } from '@xinu/proto/validators';
import { FakeHousehold } from '../../../fakes/house/index.ts';
import { Sonos } from '../../src/house/makers/sonos/index.ts';
import { type AskPlayer, PlayerSaidNo } from '../../src/house/makers/sonos/player.ts';
import type { Value } from '../../src/house/model.ts';
import { FakeClock } from '../support/fake-clock.ts';

function rooms() {
  const home = new FakeHousehold();
  const kitchen = home.speaker('Kitchen');
  const study = home.speaker('Study', { volume: 85 });
  const hall = home.speaker('Hall', { volume: 90 });
  home.joins(study, kitchen);
  const clock = new FakeClock();
  const excluded: string[] = [];
  const sonos = new Sonos(clock, () => [...excluded]);
  const writes: string[] = [];
  const on: { ask?: (action: string, ref: string) => void } = {};
  const ask: AskPlayer = async (ref, { soap, checks = [], beforeSend }, what) => {
    const action = /#(\w+)"$/.exec(soap?.action ?? '')?.[1] ?? '';
    // The way to a speaker reads these in the turn of the write.
    for (const { question, accept } of checks) await accept(await ask(ref, question, 'question'));
    beforeSend?.();
    if (what === 'act') writes.push(action);
    on.ask?.(action, ref);
    return home.answer(ref, action, soap?.body ?? '');
  };
  const act = async (value: Value, ref = kitchen.ref, request = {}) => {
    const done = sonos.act(ask, {
      value,
      ref,
      request,
      allowed: (id) => ({ name: home.of(id).name, most: 40 }),
    });
    await clock.advance(2_000);
    return done;
  };
  return { kitchen, study, hall, home, excluded, writes, on, act };
}

for (const [value, refused, why] of [
  ['playing', 'Play', /play/i],
  ['radio', 'SetAVTransportURI', /station|radio/i],
  ['join', 'SetAVTransportURI', /join/i],
] as const)
  test(`house.sonos.writes: a refused ${value} still reports the volume change`, async () => {
    const { kitchen, study, home, writes, on, act } = rooms();
    if (value === 'join') home.parts(study);
    on.ask = (action) => {
      if (action === refused) throw new PlayerSaidNo(701);
    };
    const done = value === 'join' ? await act({ with: kitchen.ref }, study.ref) : await act(value);
    assert.deepEqual(writes, ['SetVolume', refused]);
    assert.deepEqual([done.result, done.others, study.volume], ['failed', true, 40]);
    assert.match(done.words ?? '', /turned down Study/);
    assert.match(done.words ?? '', why);
    assert.ok(
      validateHouseActOutcome({
        part: 'prt_01JZ0000000000000000000000',
        at: 1,
        result: done.result,
        words: done.words,
      }),
    );
  });

test('house.sonos.writes: a new leader refusing the retry does not erase earlier reductions', async () => {
  const { kitchen, study, hall, home, writes, on, act } = rooms();
  on.ask = (action, ref) => {
    if (action !== 'Play') return;
    if (ref === kitchen.ref) home.joins(kitchen, hall);
    else throw new PlayerSaidNo(701);
  };
  const done = await act('playing');
  assert.deepEqual(writes, ['SetVolume', 'Play', 'SetVolume', 'Play']);
  assert.deepEqual([study.volume, hall.volume], [40, 40]);
  assert.deepEqual([done.result, done.others], ['failed', true]);
  assert.match(done.words ?? '', /Study/);
  assert.match(done.words ?? '', /Hall/);
});

test('house.sonos.writes: a selected station is reported even if Play is refused', async () => {
  const { study, on, act } = rooms();
  study.volume = 20;
  on.ask = (action) => {
    if (action === 'Play') throw new PlayerSaidNo(701);
  };
  const done = await act('radio');
  assert.deepEqual([done.result, done.others], ['failed', true]);
  assert.match(done.words ?? '', /selected|set the station/i);
  assert.doesNotMatch(done.words ?? '', /turned down/);
});

for (const value of ['playing', 'radio', 'next'])
  test(`house.sonos.writes: a new member after the volume check blocks ${value}`, async () => {
    const { kitchen, study, hall, home, writes, on, act } = rooms();
    on.ask = (action, ref) => {
      if (ref === study.ref && action === 'GetVolume' && study.volume === 40) home.joins(hall, kitchen);
    };
    const done = await act(value);
    assert.deepEqual(writes, ['SetVolume']);
    assert.deepEqual([done.result, done.others, hall.volume], ['failed', true, 90]);
    assert.match(done.words ?? '', /Study/);
    assert.match(done.words ?? '', /group/i);
  });

test('house.sonos.writes: a new exclusion while selecting a station stops Play', async () => {
  const { study, home, excluded, writes, on, act } = rooms();
  home.keepsGroup = true;
  on.ask = (action) => {
    if (action === 'GetMediaInfo' && writes.includes('SetAVTransportURI')) excluded.push(study.ref);
  };
  const done = await act('radio');
  assert.deepEqual(writes, ['SetVolume', 'SetAVTransportURI']);
  assert.deepEqual([done.result, done.others], ['failed', true]);
  assert.match(done.words ?? '', /Not mine/);
});

test('house.sonos.writes: a follower excluded during a volume read prevents the reduction and join', async () => {
  const { kitchen, study, hall, excluded, writes, on, act } = rooms();
  on.ask = (action) => {
    if (action === 'GetVolume') excluded.push(study.ref);
  };
  const done = await act({ with: kitchen.ref }, hall.ref);
  assert.deepEqual(writes, []);
  assert.equal(done.result, 'refused');
});

test('house.sonos.writes: losing the track readback never repeats an accepted Next', async () => {
  const { kitchen, writes, on, act } = rooms();
  on.ask = (action) => {
    if (action === 'GetPositionInfo' && writes.includes('Next')) throw new PlayerSaidNo(800);
  };
  const done = await act('next');
  assert.deepEqual([writes, kitchen.at], [['SetVolume', 'Next'], 1]);
  assert.deepEqual([done.result, done.others], ['failed', true]);
  assert.match(done.words ?? '', /Study/);
  assert.doesNotMatch(done.words ?? '', /did not start|refused/i);
});

test('house.sonos.writes: a shared skip reports the same reduction to both rooms', async () => {
  const { kitchen, study, writes, act } = rooms();
  kitchen.at = kitchen.tracks.length - 1;
  const request = {};
  const first = await act('next', kitchen.ref, request);
  const second = await act('next', study.ref, request);
  assert.deepEqual(writes, ['SetVolume', 'Next']);
  assert.deepEqual([first.result, second.result], ['failed', 'failed']);
  assert.match(first.words ?? '', /turned down Study/);
  assert.equal(second.words, first.words);
});

test('house.sonos.writes: a late change to the destination blocks a join after turning down', async () => {
  const { kitchen, study, hall, home, writes, on, act } = rooms();
  on.ask = (action, ref) => {
    if (action === 'GetVolume' && ref === hall.ref && hall.volume === 40) home.parts(study);
  };
  const done = await act({ with: kitchen.ref }, hall.ref);
  assert.deepEqual(writes, ['SetVolume']);
  assert.deepEqual([done.result, done.others, hall.lead], ['failed', true, hall.ref]);
  assert.match(done.words ?? '', /turned down Hall/);
});

for (const when of ['before', 'after', 'on the last read of'])
  test(`house.sonos.writes: a matching URI without membership ${when} a join`, async () => {
    const { kitchen, hall, writes, on, act } = rooms();
    hall.volume = 20;
    const uri = `x-rincon:${kitchen.ref}`;
    if (when === 'before') hall.uri = uri;
    on.ask = (action, ref) => {
      if (ref !== hall.ref) return;
      if (when === 'after' && action === 'SetAVTransportURI') {
        hall.lies = true;
        hall.uri = uri;
      }
      if (when === 'on the last read of' && action === 'GetMute') hall.lead = hall.ref;
    };
    const done = await act({ with: kitchen.ref }, hall.ref);
    assert.equal(hall.uri, uri);
    assert.equal(hall.lead, hall.ref);
    assert.notEqual(done.result, 'confirmed');
    assert.deepEqual(writes, when === 'before' ? [] : ['SetAVTransportURI']);
  });

for (const report of ['missing', 'invalid', 'conflicting'])
  test(`house.sonos.writes: ${report} CurrentMute after an ineffective unmute`, async () => {
    const { kitchen, home, writes, on, act } = rooms();
    kitchen.muted = true;
    on.ask = (action) => {
      kitchen.lies = action === 'SetMute';
    };
    const answer = home.answer.bind(home);
    home.answer = (ref, action, body) => {
      const told = answer(ref, action, body);
      if (action !== 'GetMute' || !writes.includes('SetMute')) return told;
      const mute = '<CurrentMute>1</CurrentMute>';
      const invalid = report === 'invalid' ? '<CurrentMute>2</CurrentMute>' : '';
      const reply = report === 'conflicting' ? '<CurrentMute>0</CurrentMute>' + mute : invalid;
      return { ...told, body: told.body.replace(mute, reply) };
    };
    const done = await act({ volume: 12 });
    assert.deepEqual(writes, ['SetVolume', 'SetMute']);
    assert.deepEqual([kitchen.volume, kitchen.muted], [12, true]);
    assert.equal(done.result, 'failed');
    assert.match(done.words ?? '', /mute/);
  });
