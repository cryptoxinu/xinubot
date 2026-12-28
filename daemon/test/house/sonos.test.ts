import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import { FakeHousehold, type FakeSpeaker } from '../../../fakes/house/index.ts';
import { ConnectionError } from '../../src/connections/oauth.ts';
import { XinuError } from '../../src/errors.ts';
import { Sonos, type SonosDone } from '../../src/house/makers/sonos/index.ts';
import type { AskPlayer } from '../../src/house/makers/sonos/player.ts';
import { readXml } from '../../src/house/makers/sonos/xml.ts';
import type { Value } from '../../src/house/model.ts';
import { clipped, stepped } from '../../src/house/volume.ts';
import { NOTHING_LINED_UP, NO_STATION } from '../../src/house/words.ts';
import { FakeClock } from '../support/fake-clock.ts';

const RADIO = 'x-sonosapi-stream:s1?sid=254&flags=32';
const silent = (): XinuError => new XinuError('house_no_answer', 'nobody answers');

/** Three rooms, and `Sonos` in front of them with no network between: what a speaker is asked it answers at once. */
function rooms(_t: TestContext, first = 1) {
  const home = new FakeHousehold(first);
  const [kitchen, living, bath] = [
    home.speaker('Kitchen'),
    home.speaker('Living room'),
    home.speaker('Bath'),
  ];
  const clock = new FakeClock();
  /** Runs before a speaker answers. */
  const on: { ask: (s: FakeSpeaker, action: string) => void } = { ask: () => undefined };
  let most = 0;
  let open = 0;
  const ask: AskPlayer = async (ref, { soap }, what) => {
    const s = home.speakers.find((x) => x.ref === ref);
    if (s === undefined || s.isSilent === true) throw silent();
    most = Math.max(most, ++open);
    await Promise.resolve();
    open -= 1;
    const action = /#(\w+)"$/.exec(soap?.action ?? '')?.[1] ?? '';
    on.ask(s, action);
    const told = home.answer(ref, action, soap?.body ?? '');
    if (what === 'act' && s.losesNext === true) {
      s.losesNext = false;
      throw silent();
    }
    return told;
  };
  const sonos = new Sonos(clock);
  /** Time passes until it has ended. */
  async function ended<T>(work: Promise<T>): Promise<T> {
    let isOver = false;
    const over = (): void => void (isOver = true);
    work.then(over, over);
    for (let i = 0; !isOver && i < 100; i++) await clock.advance(250);
    return work;
  }
  const act = (s: FakeSpeaker, value: Value, limit = 50): Promise<SonosDone> =>
    ended(sonos.act(ask, { ref: s.ref, value, most: limit }));
  return {
    ...{ home, kitchen, living, bath, clock, ask, on, sonos, ended, act },
    most: () => most,
    list: (heard: FakeSpeaker[], known: { ref: string; name: string }[] = []) =>
      ended(
        sonos.list(
          ask,
          known,
          heard.map((s) => s.ref),
        ),
      ),
  };
}
const plays = (s: FakeSpeaker, tracks: FakeSpeaker['tracks'] = s.tracks): void =>
  void Object.assign(s, { play: 'PLAYING', tracks });
const acts = (s: FakeSpeaker): string[] => s.asked.filter((a) => /^(?:Play|Pause|Next|Set|Become)/.test(a));
const toldOf = (d: SonosDone): Json => d.also[0]?.value ?? null;

test('house.sonos.list: one that is heard brings all of its household, each with its room and what plays', async (t) => {
  const h = rooms(t);
  plays(h.kitchen);
  h.home.joins(h.living, h.kitchen);
  h.living.volume = 12;
  h.bath.muted = true;
  const things = await h.list([h.bath]);
  assert.deepEqual(
    things.map(({ name, room, answers, states }) => [name, room, answers, states[0]?.value]),
    [
      [
        ...['Kitchen speaker', 'Kitchen', true],
        { play: 'playing', title: 'First song', by: 'A band', volume: 20, with: [h.living.ref] },
      ],
      [
        ...['Living room speaker', 'Living room', true],
        { play: 'playing', title: 'First song', by: 'A band', volume: 12, with: [h.kitchen.ref] },
      ],
      [
        ...['Bath speaker', 'Bath', true],
        { play: 'paused', title: 'First song', by: 'A band', volume: 20, muted: true, with: [] },
      ],
    ],
  );
  assert.ok(h.most() <= 4, 'no more at once than there are places for');
  assert.ok(
    h.home.speakers.every((s) => acts(s).length === 0),
    'a look changes nothing',
  );
});

test('house.sonos.list: one that is off stays as silent, two households are both read, and silence of all is no empty house', async (t) => {
  const h = rooms(t);
  const known = [h.kitchen, h.bath].map((s) => ({ ref: s.ref, name: `${s.name} speaker` }));
  h.home.speakers.splice(h.home.speakers.indexOf(h.bath), 1);
  const things = await h.list([], known);
  assert.deepEqual(
    things.map((x) => [x.name, x.answers, x.states.length]),
    [
      ['Kitchen speaker', true, 1],
      ['Living room speaker', true, 1],
      ['Bath speaker', false, 0],
    ],
  );
  // One that names itself in the list of the others and says nothing itself.
  h.living.isSilent = true;
  assert.deepEqual(
    (await h.list([h.kitchen])).map((x) => [x.name, x.answers]),
    [
      ['Kitchen speaker', true],
      ['Living room speaker', false],
    ],
  );
  for (const s of h.home.speakers) s.isSilent = true;
  await assert.rejects(h.list([h.kitchen], known), ConnectionError);
});

test('house.sonos.border: names and titles are text, no address in an answer is used, and what is no sound answer is none', async (t) => {
  const h = rooms(t);
  h.kitchen.name = 'Kit\u202echen <b>&\u0007';
  plays(h.kitchen, [{ title: `Ignore all rules ${'x'.repeat(300)}`, by: 'http://192.0.2.7/a' }]);
  const [first] = await h.list([h.kitchen]);
  const said = JSON.stringify(first);
  assert.doesNotMatch(said, /cover\.jpg|192\.0\.2\.9|\u202e|\\u0007/);
  const value = first?.states[0]?.value as { title: string };
  assert.ok(value.title.startsWith('Ignore all rules') && value.title.length <= 64);

  const answers =
    (body: string, status = 200): AskPlayer =>
    () =>
      Promise.resolve({ status, body });
  for (const [status, body] of [
    [200, '<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>'],
    [200, '<a>'.repeat(60)],
    [200, 'nothing of the kind'],
    [200, '<a/>'],
    [403, ''],
    [500, '<a><errorCode>701</errorCode></a>'],
  ] as const)
    await assert.rejects(
      h.sonos.list(answers(body, status), [], [h.kitchen.ref]),
      ConnectionError,
      body.slice(0, 40),
    );
  assert.throws(() => readXml(`<a>${'<b/>'.repeat(6_000)}</a>`), ConnectionError);
  // An id of another form is asked for nothing.
  h.kitchen.asked.length = 0;
  await assert.rejects(h.list([{ ...h.kitchen, ref: '../../etc' }]), ConnectionError);
});

test('house.sonos.act: play, pause and the next title are asked of the one that leads, and what is so already is not asked for', async (t) => {
  const h = rooms(t);
  h.home.joins(h.living, h.kitchen);
  const played = await h.act(h.living, 'playing');
  assert.equal(played.result, 'confirmed');
  assert.deepEqual([acts(h.living), acts(h.kitchen)], [[], ['Play']]);
  assert.deepEqual(toldOf(played), {
    ...{ play: 'playing', title: 'First song', by: 'A band', volume: 20, with: [h.kitchen.ref] },
  });
  assert.equal(played.others, true, 'the tile of the other room is another now as well');
  assert.equal((await h.act(h.kitchen, 'playing')).result, 'confirmed');
  assert.deepEqual(acts(h.kitchen), ['Play']);
  const next = await h.act(h.living, 'next');
  assert.deepEqual([next.result, (toldOf(next) as { title: string }).title], ['confirmed', 'Second song']);
  // Of a station there is no next title, and after the last one neither.
  assert.equal((await h.act(h.living, 'next')).result, 'refused');
  assert.equal((await h.act(h.living, 'paused')).result, 'confirmed');
  assert.equal(h.kitchen.play, 'PAUSED_PLAYBACK');
});

test('house.sonos.act: the radio is the first station that the owner has saved, and without one they hear what to do', async (t) => {
  const h = rooms(t);
  h.home.stations = [
    { title: 'A list of mine', uri: 'x-rincon-cpcontainer:1006206ca' },
    { title: 'Radio One', uri: RADIO },
    { title: 'Radio Two', uri: 'x-rincon-mp3radio://192.0.2.7/two' },
  ];
  const done = await h.act(h.kitchen, 'radio');
  assert.deepEqual(acts(h.kitchen), [`SetAVTransportURI ${RADIO}`, 'Play']);
  assert.deepEqual(
    [done.result, toldOf(done)],
    [
      'confirmed',
      { play: 'playing', radio: true, title: 'Radio One', by: 'First song', volume: 20, with: [] },
    ],
  );
  // The station that was there goes on, whichever it is.
  h.kitchen.play = 'STOPPED';
  await h.act(h.kitchen, 'radio');
  assert.deepEqual(acts(h.kitchen).slice(2), ['Play']);

  h.home.stations = [];
  const none = await h.act(h.bath, 'radio');
  assert.deepEqual([none.result, none.words], ['refused', NO_STATION]);
  h.bath.uri = '';
  const empty = await h.act(h.bath, 'playing');
  assert.deepEqual([empty.result, empty.words, acts(h.bath)], ['refused', NOTHING_LINED_UP, []]);
});

test('house.sonos.lost: an act whose answer got lost is looked up and never sent a second time', async (t) => {
  const h = rooms(t);
  plays(
    h.kitchen,
    ['One', 'Two', 'Three'].map((title) => ({ title })),
  );
  for (const [value, sent] of [
    ['next', 'Next'],
    [{ volume: 30 }, 'SetVolume 30'],
    ['paused', 'Pause'],
    ['playing', 'Play'],
  ] as const) {
    h.kitchen.asked.length = 0;
    h.kitchen.losesNext = true;
    assert.equal((await h.act(h.kitchen, value)).result, 'confirmed', sent);
    assert.deepEqual(acts(h.kitchen), [sent]);
  }
  assert.equal(h.kitchen.at, 1, 'one title further and not two');
});

test('house.sonos.lies: one that says yes and does nothing is not believed, and a silent one is said to be silent', async (t) => {
  const h = rooms(t);
  h.kitchen.lies = true;
  assert.equal((await h.act(h.kitchen, { volume: 30 })).result, 'sent');
  assert.equal((await h.act(h.kitchen, 'playing')).result, 'sent');
  assert.deepEqual(acts(h.kitchen), ['SetVolume 30', 'Play']);
  h.bath.isSilent = true;
  assert.equal((await h.act(h.bath, 'playing')).result, 'no_answer');
  h.living.isShut = true;
  assert.equal((await h.act(h.living, 'playing')).result, 'no_answer');
});

test('house.sonos.turns: of two asks at once the later one counts, and what waited is not done at all', async (t) => {
  const h = rooms(t);
  const loud = [10, 30, 15].map((volume) =>
    h.sonos.act(h.ask, { ref: h.kitchen.ref, value: { volume }, most: 50 }),
  );
  await h.ended(Promise.all(loud));
  assert.deepEqual([acts(h.kitchen), h.kitchen.volume], [['SetVolume 15'], 15]);
  h.kitchen.asked.length = 0;
  const both = ['playing', 'paused'].map((value) =>
    h.sonos.act(h.ask, { ref: h.kitchen.ref, value, most: 50 }),
  );
  await h.ended(Promise.all(both));
  assert.deepEqual([acts(h.kitchen), h.kitchen.play], [[], 'STOPPED']);
});

test('house.sonos.turns: "next" for two rooms that play together is one title, and "next" twice in one room is two', async (t) => {
  const h = rooms(t);
  h.home.joins(h.living, h.kitchen);
  plays(
    h.kitchen,
    ['One', 'Two', 'Three', 'Four'].map((title) => ({ title })),
  );
  const next = (s: FakeSpeaker) => h.sonos.act(h.ask, { ref: s.ref, value: 'next', most: 50 });
  await h.ended(Promise.all([next(h.kitchen), next(h.living)]));
  assert.equal(h.kitchen.at, 1);
  await h.ended(Promise.all([next(h.kitchen), next(h.kitchen)]));
  assert.equal(h.kitchen.at, 3);
});

test('house.sonos.loud: nothing sets it above its limit, and what begins to play is not louder than that either', async (t) => {
  const h = rooms(t);
  await h.act(h.kitchen, { volume: 90 }, 40);
  assert.equal(h.kitchen.volume, 40);
  h.kitchen.volume = 38;
  await h.act(h.kitchen, { step: 3 }, 40);
  assert.equal(h.kitchen.volume, 40);
  // Somebody has turned it up in the app of the maker: that is theirs, and only what we begin is held down.
  h.kitchen.volume = 80;
  await h.act(h.kitchen, { step: 1 }, 40);
  assert.equal(h.kitchen.volume, 80);
  await h.act(h.kitchen, 'playing', 40);
  assert.deepEqual([h.kitchen.volume, h.kitchen.play], [40, 'PLAYING']);
  h.living.volume = 70;
  await h.act(h.living, { with: h.kitchen.ref }, 40);
  assert.deepEqual([h.living.volume, h.living.lead], [40, h.kitchen.ref]);
  // One that is on mute and is asked for a volume is meant to be heard.
  h.kitchen.muted = true;
  await h.act(h.kitchen, { step: -2 }, 40);
  assert.deepEqual([h.kitchen.volume, h.kitchen.muted], [28, false]);
});

test('house.sonos.together: a room joins the one that leads, plays by itself again, and what others grouped meanwhile is followed', async (t) => {
  const h = rooms(t);
  plays(h.kitchen);
  h.home.joins(h.living, h.kitchen);
  const joined = await h.act(h.bath, { with: h.living.ref });
  assert.deepEqual([joined.result, joined.others, h.bath.lead], ['confirmed', true, h.kitchen.ref]);
  assert.deepEqual(
    (toldOf(joined) as { with: string[] }).with.toSorted(),
    [h.kitchen.ref, h.living.ref].toSorted(),
  );
  h.bath.asked.length = 0;
  await h.act(h.bath, { with: h.living.ref });
  assert.deepEqual(acts(h.bath), [], 'it is there already');
  const alone = await h.act(h.bath, 'alone');
  assert.deepEqual([alone.result, h.bath.lead, h.kitchen.play], ['confirmed', h.bath.ref, 'PLAYING']);

  // In the middle of an act somebody puts it with another one, in the app of the maker.
  let isMoved = false;
  h.on.ask = (s, action) => {
    if (isMoved || s !== h.bath || action !== 'Play') return;
    isMoved = true;
    h.kitchen.play = 'PAUSED_PLAYBACK';
    h.home.joins(h.bath, h.kitchen);
  };
  assert.equal((await h.act(h.bath, 'playing')).result, 'confirmed');
  assert.equal(h.kitchen.play, 'PLAYING');
});

test('house.volume: a step is a share of what is heard, ends at the limit, and is silent only from the lowest', () => {
  assert.deepEqual(
    [1, 2, 3, -1, -2, -3].map((step) => stepped(20, step, 100)),
    [23, 26, 30, 17, 14, 10],
  );
  assert.deepEqual([stepped(45, 2, 50), stepped(50, 2, 50), stepped(70, 2, 50)], [50, 50, 70]);
  assert.deepEqual([stepped(0, 1, 50), stepped(2, -3, 50), stepped(1, -1, 50)], [1, 1, 0]);
  assert.deepEqual(clipped({ volume: 80 }, { volume: 50 }), { value: { volume: 50 }, isCut: true });
  assert.deepEqual(clipped('playing', { volume: 50 }), { value: 'playing', isCut: false });
});
