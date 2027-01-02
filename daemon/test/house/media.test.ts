import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HouseLimits, Json } from '@xinu/proto';
import { quietUntil } from '../../src/attention/quiet.ts';
import type { House } from '../../src/house/house.ts';
import { MediaTalk } from '../../src/house/media/talk.ts';
import { type MediaSaid, mediaSaid, namesSaid, withoutSpotify } from '../../src/house/media/said.ts';
import { savedAs } from '../../src/house/media/saved.ts';
import {
  type Value,
  asActs,
  asTold,
  isAct,
  isTold,
  isWhatWasAsked,
  mediaBefore,
} from '../../src/house/model.ts';
import type { Cause } from '../../src/house/acts.ts';
import { NOTHING_PLAYS } from '../../src/house/words.ts';
import { codeIs } from '../support/temp-store.ts';
import { chatHouse } from './support/chat.ts';
import { type FakeDriver, THERE, prt } from './support/fake-house.ts';

const PLAYS: NonNullable<HouseLimits['plays']> = ['next', 'radio', 'together', 'step', 'favourite'];
const [KITCHEN, LIVING, BATH] = [1, 2, 3].map(prt);
const speaker =
  (n: number, room: string, more: Record<string, Json> = {}) =>
  (d: FakeDriver): FakeDriver =>
    d.has(n, {
      ...{ name: `${room} speaker`, kind: 'speaker' as const, room, limits: { plays: [...PLAYS] } },
      told: { media: { play: 'paused', volume: 20, with: [], ...more } },
    });
const threeRooms = (d: FakeDriver): void => {
  for (const add of [speaker(1, 'Kitchen'), speaker(2, 'Living room'), speaker(3, 'Bath')]) add(d);
  d.has(4, { name: 'Kitchen lamp', kind: 'light', told: { power: 'on' }, room: 'Kitchen' });
};

/** The house as it is, but for what one of its methods says. */
const withOwn = (house: House, own: Pick<House, 'favourites'>): House =>
  new Proxy(house, {
    get(of, name) {
      if (name === 'favourites') return own.favourites;
      const v: unknown = Reflect.get(of, name, of);
      return typeof v === 'function' ? (v.bind(of) as unknown) : v;
    },
  });
/** The house in a talk, in which code reads what is said of music before anything else does. */
async function musicHouse(
  t: TestContext,
  has: (d: FakeDriver) => void = threeRooms,
  there?: (d: FakeDriver) => void,
) {
  const h = await chatHouse(t, has, there);
  /** What is saved in the app of the maker, and how often somebody has said no for Spotify. */
  const saved: { titles: string[]; refused: number } = { titles: [], refused: 0 };
  const noSpotify = (): undefined => {
    saved.refused += 1;
  };
  const media = new MediaTalk({
    house: withOwn(h.house, { favourites: () => Promise.resolve(saved.titles) }),
    talk: h.talk,
    clock: h.clock,
    noSpotify,
  });
  /** What was asked of which speaker, in order. */
  const did: [string, Value][] = [];
  const act = h.driver.act.bind(h.driver);
  h.driver.act = (part, ability, value, o) => {
    did.push([part, value]);
    return act(part, ability, value, o);
  };
  return {
    ...{ ...h, did, saved },
    /** True: code has answered it. */
    async hears(words: string): Promise<boolean> {
      const at = h.wrote(words);
      const work = media.handle(
        { ...at, words, bot: 'main', space: 'personal' },
        { signal: new AbortController().signal, read: (fn) => h.store.readTx(fn) },
      );
      await h.clock.advance(3_000);
      const answer = await work;
      if (answer === 'pass' || 'also' in answer) return false;
      h.store.tx((x) => answer.handled(x));
      await h.clock.advance(20);
      return true;
    },
    is: (n: number, more: Record<string, Json>) =>
      h.driver.tells(n, 'media', { play: 'paused', volume: 20, with: [], ...more }),
    media: (n: number) => h.part(n)?.state.find((s) => s.ability === 'media')?.value as Record<string, Json>,
  };
}

test('house.media.value: a speaker is asked only for what it can, and an older one for no more than before', () => {
  const [all, few]: HouseLimits[] = [{ plays: [...PLAYS] }, {}];
  for (const v of [
    'next',
    'radio',
    'alone',
    { favourite: 'dinner jazz' },
    { step: -3 },
    { step: 1 },
    { with: KITCHEN ?? '' },
  ] as Value[]) {
    assert.equal(isAct('media', v, all ?? {}), true, JSON.stringify(v));
    assert.equal(isAct('media', v, few ?? {}), false, JSON.stringify(v));
  }
  for (const v of ['playing', 'paused', { volume: 0 }, { volume: 100 }] as Value[])
    assert.equal(isAct('media', v, few ?? {}), true);
  for (const v of [
    { step: 0 },
    { step: 4 },
    { volume: 101 },
    { step: 1, volume: 3 },
    {},
    'loud',
    { favourite: '' },
    { favourite: 'a\nb' },
  ] as Value[])
    assert.equal(isAct('media', v, all ?? {}), false, JSON.stringify(v));
});

test('house.media.value: what it tells settles what it was asked, but for "next" and a step, which it says itself', () => {
  const told = { play: 'playing', radio: true, title: 'Radio One', volume: 20, with: ['b'] };
  const cases: [Value, boolean][] = [
    ['playing', true],
    ['paused', false],
    ['radio', true],
    ['next', false],
    ['alone', false],
    [{ favourite: 'Radio One' }, false],
    [{ with: 'b' }, true],
    [{ with: 'c' }, false],
    [{ volume: 21 }, true],
    [{ volume: 40 }, false],
    [{ step: 1 }, false],
  ];
  for (const [asked, is] of cases)
    assert.equal(isWhatWasAsked('media', asked, told), is, JSON.stringify(asked));
  assert.deepEqual(asTold('media', 'next', told), { play: 'playing', radio: true, volume: 20, with: ['b'] });
  assert.deepEqual(asTold('media', 'alone', told), { ...told, with: [] });
  assert.deepEqual(
    [isTold('media', told), isTold('media', { ...told, title: 'x'.repeat(65) })],
    [true, false],
  );
});

test('house.media.unknown: a speaker that cannot say what plays has not been set by anybody', async (t) => {
  const h = await musicHouse(t);
  const told = (): number =>
    h.log_().filter((r) => r['ability'] === 'media' && r['result'] === 'told').length;
  h.is(1, { play: 'playing', volume: 20 });
  await h.clock.advance(20);
  const before = told();
  h.driver.tells(1, 'media', { volume: 20, muted: false });
  await h.clock.advance(20);
  assert.deepEqual(h.media(1), { volume: 20, muted: false }, 'the tile no longer claims that it plays');
  h.is(1, { play: 'playing', volume: 20 });
  await h.clock.advance(20);
  assert.equal(h.media(1)['play'], 'playing');
  assert.equal(told(), before, 'nobody has turned it, so a rule may try it again');
  h.driver.tells(1, 'media', { play: 'playing', volume: 20 });
  await h.clock.advance(20);
  assert.equal(told(), before, 'nor when it only cannot say who plays along');
  h.driver.tells(1, 'media', { volume: 20 });
  await h.clock.advance(20);
  h.is(1, { play: 'paused', volume: 20 });
  await h.clock.advance(20);
  assert.equal(told(), before + 1, 'a pause is somebody, also while it could not say what plays');
  await h.clock.advance(60_000);
  h.driver.tells(1, 'media', { volume: 35 });
  await h.clock.advance(20);
  assert.equal(told(), before + 2, 'and so is another volume, whatever else is not known');
});

test('house.media.undo: only what an act has moved is set back, and what nobody can set back is not offered', () => {
  const now = { play: 'paused', title: 'A song', volume: 20, with: ['b', 'c'] };
  assert.deepEqual(asActs('media', mediaBefore({ volume: 40 }, now)), [{ volume: 20 }]);
  assert.deepEqual(asActs('media', mediaBefore({ step: 2 }, now)), [{ volume: 20 }]);
  assert.deepEqual(asActs('media', mediaBefore('playing', now)), ['paused']);
  assert.deepEqual(asActs('media', mediaBefore('alone', now)), [{ with: 'b' }]);
  assert.deepEqual(asActs('media', mediaBefore({ with: 'd' }, { ...now, with: [] })), ['alone']);
  assert.equal(mediaBefore('next', now), null);
  assert.equal(mediaBefore('radio', { ...now, play: 'playing' }), null);
  // What was brought down before it began to sound gets its volume back, once it is still or by itself.
  const loud = { ...now, volume: 40, with: [] };
  assert.deepEqual(asActs('media', mediaBefore({ with: 'd' }, loud, 25)), ['alone', { volume: 40 }]);
  assert.deepEqual(asActs('media', mediaBefore('playing', loud, 25)), ['paused', { volume: 40 }]);
  assert.deepEqual(asActs('media', mediaBefore({ with: 'd' }, loud, 40)), ['alone']);
});

test('house.media.beside: the next title twice is two titles, a step goes on from where the one before it ends, and a volume does not replace a pause', async (t) => {
  const h = await musicHouse(t);
  h.is(1, { play: 'playing' });
  await h.clock.advance(20);
  const answers: ((r: 'confirmed' | 'refused') => void)[] = [];
  h.driver.answers.set(prt(1), () => new Promise((resolve) => void answers.push(resolve)));
  /** Both are asked before the first of them has an answer. */
  async function twice(values: [Value, Value], results: ['confirmed' | 'refused', 'confirmed' | 'refused']) {
    const started: ReturnType<typeof h.act>[] = [];
    for (const value of values) {
      started.push(h.act(1, 'media', value));
      // Until this one has gone out, another one does not meet it.
      await h.clock.advance(20);
    }
    const ids = started.flatMap((s) => s.rows.map((r) => r.id));
    const volume = h.media(1)['volume'];
    for (const r of results) {
      answers.shift()?.(r);
      await h.clock.advance(20);
    }
    const ended = await Promise.all(started.map((s) => h.house.ended(s)));
    assert.equal(new Set(ids).size, 2, 'each has a row of its own');
    return { volume, results: ended.flat().map((o) => o.result), did: h.did.splice(0).map(([, v]) => v) };
  }
  const next = await twice(['next', 'next'], ['confirmed', 'refused']);
  assert.deepEqual(
    [next.did, next.results],
    [
      ['next', 'next'],
      ['confirmed', 'refused'],
    ],
  );
  const step = { step: 2 };
  const steps = await twice([step, step], ['confirmed', 'refused']);
  assert.deepEqual(
    [steps.did, steps.results],
    [
      [step, step],
      ['confirmed', 'refused'],
    ],
  );
  assert.equal(steps.volume, 34, 'the tile shows both of them at once');
  assert.equal(h.media(1)['volume'], 26, 'and what is left when the second one was not done');
  const both = await twice([{ volume: 30 }, 'paused'], ['confirmed', 'confirmed']);
  assert.deepEqual(both.results, ['confirmed', 'confirmed']);
  assert.deepEqual([h.media(1)['volume'], h.media(1)['play']], [30, 'paused']);
  const undone = await twice(['playing', 'paused'], ['confirmed', 'confirmed']);
  assert.deepEqual(undone.results, ['replaced', 'confirmed']);
});

test('house.media.said: every word of a sentence about music is accounted for, and any other sentence is left alone', async (t) => {
  const h = await musicHouse(t);
  const speakers = new Set<string>([1, 2, 3].map(prt));
  const read = (words: string): MediaSaid | null => mediaSaid(words, h.view(), speakers);
  const says: [string, MediaSaid['wish'], (string | undefined)[] | null | 'all'][] = [
    ['Play the radio in the kitchen', { do: 'radio' }, [KITCHEN]],
    ['Could you play the radio in the kitchen, please?', { do: 'radio' }, [KITCHEN]],
    ['in the kitchen play some music', { do: 'play' }, [KITCHEN]],
    ['a bit louder in the bath', { do: 'step', by: 1 }, [BATH]],
    ['turn the music down', { do: 'step', by: -2 }, null],
    ['much quieter please', { do: 'step', by: -3 }, null],
    ['pause everywhere', { do: 'pause' }, 'all'],
    ['stop the music in every room', { do: 'pause' }, 'all'],
    ['turn off the music in the kitchen', { do: 'pause' }, [KITCHEN]],
    ['pause the kitchen', { do: 'pause' }, [KITCHEN]],
    ['the same in the living room', { do: 'same' }, [LIVING]],
    ['in the living room too', { do: 'same' }, [LIVING]],
    ['play this everywhere', { do: 'same' }, 'all'],
    ['next song', { do: 'next' }, null],
    ['set the volume to 30 percent in the bath', { do: 'volume', to: 30 }, [BATH]],
    ['Set the volume in the kitchen to 80', { do: 'volume', to: 80 }, [KITCHEN]],
    ['set the volume in the living room to 30 percent', { do: 'volume', to: 30 }, [LIVING]],
  ];
  for (const [words, wish, place] of says) {
    const said = read(words);
    assert.deepEqual(said?.wish, wish, words);
    assert.equal(said?.isEverywhere, place === 'all', words);
    assert.deepEqual(said?.place, place === 'all' ? [...speakers] : place, words);
    assert.equal(said?.isLoose, false, words);
  }
  for (const words of ['quieter', 'next', 'pause', 'louder please', 'turn it up a bit'])
    assert.equal(read(words)?.isLoose, true, words);
  for (const words of ['turn it up a bit', 'please turn that down', 'much louder', 'turn the music up'])
    assert.equal(read(words)?.isVague, /it|that/.test(words) ? true : undefined, words);
  for (const words of [
    ...['turn off the kitchen', 'turn it off', 'turn on the kitchen lamp', 'what is playing in the kitchen?'],
    ...['play the radio in the garden', 'play the radio in the kitchen at seven', 'stop', ''],
    ...["don't play the radio", 'play a game with me', 'is it too loud in the kitchen?', 'volume 130'],
    ...['pause the kitchen lamp', 'the same as yesterday', 'next the kitchen'],
  ])
    assert.equal(read(words), null, words);
});

test('house.media.talk: the four sentences, one after the other: each knows of what it is said', async (t) => {
  const h = await musicHouse(t);
  h.driver.answers.set(prt(1), () => {
    if (h.did.at(-1)?.[1] === 'radio') h.is(1, { play: 'playing', radio: true, title: 'Radio One' });
    else if (h.did.length === 2) h.is(1, { play: 'playing', radio: true, title: 'Radio One', volume: 14 });
    return Promise.resolve('confirmed');
  });
  assert.equal(await h.hears('Play the radio in the kitchen'), true);
  assert.deepEqual(h.did, [[KITCHEN, 'radio']]);
  assert.equal(h.last().body.line, '“Kitchen speaker”: the radio.');
  assert.equal(h.last().labels.untrusted, true, 'the title of a station is text from outside');
  assert.equal(await h.hears('quieter'), true);
  assert.deepEqual(h.did.splice(0), [
    [KITCHEN, 'radio'],
    [KITCHEN, { step: -2 }],
  ]);
  assert.equal(h.last().body.line, '“Kitchen speaker”: volume 14.');
  assert.equal(await h.hears('the same in the living room'), true);
  assert.deepEqual(h.did.splice(0), [[LIVING, { with: KITCHEN }]]);
  assert.equal(h.last().body.line, '“Living room speaker”: plays along.');
  h.is(1, { play: 'playing', volume: 14, with: [LIVING ?? ''] });
  h.is(2, { play: 'playing', with: [KITCHEN ?? ''] });
  h.is(3, { play: 'playing' });
  await h.clock.advance(20);
  assert.equal(await h.hears('pause everywhere'), true);
  assert.deepEqual(h.did, [
    [KITCHEN, 'paused'],
    [BATH, 'paused'],
  ]);
  assert.match(h.last().body.line, /“Living room speaker” plays together with it\.$/);
});

test('house.media.talk: a word that can mean anything is about music only where music was spoken of or is heard', async (t) => {
  const h = await musicHouse(t);
  for (const words of ['next', 'pause', 'quieter', 'turn off the kitchen'])
    assert.equal(await h.hears(words), false, words);
  h.is(3, { play: 'playing' });
  await h.clock.advance(20);
  assert.equal(await h.hears('next'), false);
  assert.equal(await h.hears('quieter'), true);
  assert.deepEqual(h.did.splice(0), [[BATH, { step: -2 }]]);
  assert.equal(await h.hears('next'), true, 'now it is spoken of');
  assert.deepEqual(h.did.splice(0), [[BATH, 'next']]);
  await h.clock.advance(31 * 60_000);
  assert.equal(await h.hears('next'), false, 'and half an hour later it can be anything again');
  assert.equal(await h.hears('next song'), true);
  h.is(3, { play: 'paused' });
  await h.clock.advance(20);
  assert.equal(await h.hears('next'), true, 'right after it, also when it has ended');
  assert.equal(h.last().body.line, NOTHING_PLAYS);
});

test('house.media.talk: "turn it up" is about the music only where nothing else at home was spoken of last', async (t) => {
  const h = await musicHouse(t, (d) => {
    speaker(1, 'Kitchen')(d);
    d.has(4, { name: 'Kitchen lamp', kind: 'light', told: { power: 'on', level: 30 }, room: 'Kitchen' });
    d.has(5, { name: 'Heating', kind: 'thermostat', told: { target: 200 } });
  });
  // One speaker, and nothing plays on it: it is not even thought of.
  assert.equal(await h.hears('turn it up'), false);
  h.is(1, { play: 'playing' });
  await h.clock.advance(20);
  // Of these words nothing tells it, and music is heard.
  assert.equal(await h.hears('turn it up'), true);
  assert.deepEqual(h.did.splice(0), [[KITCHEN, { step: 2 }]]);
  // The heating was spoken of, or the last card shows a lamp.
  for (const [before, by] of [
    ['is the heating on?', 'model'],
    ['turn on the kitchen lamp', 'code'],
  ] as const) {
    if (by === 'code') assert.equal(h.says(before), true);
    else assert.equal(await h.hears(before), false);
    await h.clock.advance(20);
    h.did.length = 0;
    assert.equal(await h.hears('turn it up a bit'), false, before);
    assert.deepEqual(h.did, [], before);
  }
  // A word for sound can only mean the music.
  assert.equal(await h.hears('louder'), true);
  assert.deepEqual(h.did, [[KITCHEN, { step: 2 }]]);
});

test('house.media.talk: once something else was said, "next one" can mean the next task, and "next song" is about the last speaker', async (t) => {
  const h = await musicHouse(t);
  for (const isPlaying of [true, false])
    for (const [words, value] of [
      ['next one', null],
      ['skip it', null],
      ['continue', null],
      ['next song', 'next'],
    ] as const) {
      const how = `${words}, ${isPlaying ? 'while it plays' : 'once it is over'}`;
      assert.equal(await h.hears('play some music in the kitchen'), true);
      h.is(1, { play: isPlaying ? 'playing' : 'paused' });
      // Another room plays too, and it is not the one that was spoken of.
      h.is(2, { play: 'playing' });
      await h.clock.advance(20);
      assert.equal(await h.hears('what is on my list today?'), false);
      h.did.length = 0;
      assert.equal(await h.hears(words), value !== null, how);
      assert.deepEqual(h.did, value === null ? [] : [[isPlaying ? KITCHEN : LIVING, value]], how);
      await h.clock.advance(4_000);
    }
});

for (const byBot of [false, true])
  test(`house.media.talk: "a bit quieter" is about the speaker of the sentence before it, which ${byBot ? 'a bot' : 'code'} carried out`, async (t) => {
    const h = await musicHouse(t);
    h.is(2, { play: 'playing' });
    await h.clock.advance(20);
    if (byBot) {
      const { runId } = h.wrote('I would like the kitchen at eighty');
      const targets = [{ part: prt(1), ability: 'media' as const, value: { volume: 80 } }];
      h.store.tx((x) => h.talk.do(x, { threadId: h.thread, runId }, targets, `bot:${runId}`));
    } else assert.equal(await h.hears('Set the volume in the kitchen to 80'), true);
    await h.clock.advance(20);
    assert.deepEqual(h.did.splice(0), [[KITCHEN, { volume: 80 }]]);
    h.is(1, { volume: 80, play: 'playing' });
    await h.clock.advance(20);
    assert.equal(await h.hears('a bit quieter'), true);
    assert.deepEqual(h.did, [[KITCHEN, { step: -1 }]]);
  });

test('house.media.talk: with nothing playing it says so, and where any can be meant it asks which', async (t) => {
  const h = await musicHouse(t);
  assert.equal(await h.hears('pause everywhere'), true);
  assert.deepEqual([h.last().body.line, h.did], [NOTHING_PLAYS, []]);
  assert.equal(await h.hears('play some music'), true);
  const { id, body } = h.last();
  assert.deepEqual([body.ask?.kind, body.ask?.parts], ['which', [KITCHEN, LIVING, BATH]]);
  h.taps(id, { action: 'pick', part: BATH ?? '' });
  await h.clock.advance(20);
  assert.deepEqual(h.did, [[BATH, 'playing']]);
});

test('house.media.loud: a number that the owner names counts as it is, also at night and through a bot, and all else keeps to the limit', async (t) => {
  const h = await musicHouse(t);
  const isNight = (): boolean => h.store.readTx((r) => quietUntil(r, h.clock.now())) !== null;
  const until = (night: boolean): void => {
    for (let i = 0; i < 24 && isNight() !== night; i++) h.clock.set(60 * 60_000);
    assert.equal(isNight(), night);
  };
  const asked = async (value: Value, cause: Cause): Promise<Value | undefined> => {
    h.act(1, 'media', value, cause);
    await h.clock.advance(100);
    return h.did.at(-1)?.[1];
  };
  const { runId } = h.wrote('Make it eighty in the kitchen');
  const theirs: Cause = `bot:${runId}`;
  const { runId: timed } = h.wrote('nobody has written this');
  h.store.tx((x) =>
    x.prepare("UPDATE runs SET source = 'automation', attended = 0 WHERE id = ?").run([timed]),
  );
  for (const night of [false, true]) {
    until(night);
    const when = night ? 'by night' : 'by day';
    for (const cause of ['you:dev_1', theirs] as const)
      assert.deepEqual(await asked({ volume: night ? 81 : 80 }, cause), { volume: night ? 81 : 80 }, when);
    for (const cause of ['rule:one', `bot:${timed}`, 'bot:gone'] as const)
      assert.deepEqual(await asked({ volume: 90 }, cause), { volume: night ? 25 : 50 }, `${cause} ${when}`);
    assert.equal(await h.hears('set the volume to 90 in the kitchen'), true);
    assert.deepEqual(h.did.at(-1), [KITCHEN, { volume: 90 }]);
    assert.equal(h.last().body.line, '“Kitchen speaker”: volume 90.');
  }
  h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { loudest: 80 }));
  assert.deepEqual(await asked({ volume: 70 }, 'rule:one'), { volume: 40 });
  assert.throws(
    () => h.store.tx((x) => h.house.edits.patchPart(x, prt(4), { loudest: 80 })),
    codeIs('invalid_argument'),
  );
});

test('house.media.undo: "Undo" of a room that a rule joined by night parts it again and gives it its volume back', async (t) => {
  const h = await musicHouse(t);
  h.is(1, { volume: 40 });
  await h.clock.advance(20);
  const isNight = (): boolean => h.store.readTx((r) => quietUntil(r, h.clock.now())) !== null;
  for (let i = 0; i < 24 && !isNight(); i++) h.clock.set(60 * 60_000);
  const { runId } = h.wrote('the same in the kitchen');
  const targets = [{ part: prt(1), ability: 'media' as const, value: { with: LIVING ?? '' } }];
  h.store.tx((x) => h.talk.do(x, { threadId: h.thread, runId }, targets, 'rule:night'));
  await h.clock.advance(20);
  h.taps(h.last().id, { action: 'undo' });
  await h.clock.advance(20);
  assert.deepEqual(h.did, [
    [KITCHEN, { with: LIVING }],
    [KITCHEN, 'alone'],
    [KITCHEN, { volume: 40 }],
  ]);
  assert.equal(h.last().body.line, 'Set back as it was.');
});

test('house.media.undo: "Undo" of a volume leaves what plays, and that of a pause leaves the volume', async (t) => {
  const h = await musicHouse(t);
  h.is(1, { play: 'playing' });
  await h.clock.advance(20);
  await h.hears('volume 30 in the kitchen');
  h.taps(h.last().id, { action: 'undo' });
  await h.clock.advance(20);
  assert.deepEqual(h.did.splice(0), [
    [KITCHEN, { volume: 30 }],
    [KITCHEN, { volume: 20 }],
  ]);
  await h.hears('pause the kitchen');
  h.taps(h.last().id, { action: 'undo' });
  await h.clock.advance(20);
  assert.deepEqual(h.did, [
    [KITCHEN, 'paused'],
    [KITCHEN, 'playing'],
  ]);
});

test('house.elsewhere.media: music is of the speakers of the house that was named, and then of the one last spoken of', async (t) => {
  const at = (n: number, room: string) => (d: FakeDriver) =>
    d.has(
      n,
      {
        ...{ name: `${room} speaker`, kind: 'speaker' as const, room, limits: { plays: [...PLAYS] } },
        told: { media: { play: 'playing', volume: 20, with: [] } },
      },
      THERE,
    );
  const h = await musicHouse(t, threeRooms, (d) => void at(11, 'Kitchen')(d));
  const there: string[] = [];
  const act = h.lake.act.bind(h.lake);
  h.lake.act = (part, ability, value, o) => {
    there.push(`${part} ${JSON.stringify(value)}`);
    return act(part, ability, value, o);
  };
  assert.equal(await h.hears('pause the kitchen at the lake house'), true);
  assert.deepEqual([h.did, there], [[], [`${prt(11)} "paused"`]]);
  assert.equal(await h.hears('play the radio in the kitchen'), true);
  assert.deepEqual([h.did, there.at(-1)], [[], `${prt(11)} "radio"`]);
  // A room that is in one house alone is that one, whatever was spoken of before.
  assert.equal(await h.hears('play the radio in the bath'), true);
  assert.deepEqual(h.did, [[BATH, 'radio']]);
  assert.equal(there.length, 2);
});

test('house.media.favourite: a name is that of the one that is called so, or of the only one it stands in', () => {
  const titles = [
    'Dinner Jazz',
    'Morning run',
    'Morning calm',
    'The Sunday playlist',
    'Dinner Jazz',
    'Café “Nuit”',
  ];
  const cases: [string, number | 'none' | 'several'][] = [
    ['dinner jazz', 0],
    ['my Dinner Jazz playlist', 0],
    ['jazz', 0],
    ['morning', 'several'],
    ['morning calm', 2],
    ['sunday', 3],
    ['café nuit', 5],
    ['run', 1],
    ['ning', 'none'],
    ['polka', 'none'],
    ['', 'none'],
  ];
  for (const [said, is] of cases) assert.equal(savedAs(said, titles), is, said);
});

test('house.media.favourite: a sentence is read in each way that it can be meant, the whole of it first', async (t) => {
  const h = await musicHouse(t);
  const read = (text: string) =>
    namesSaid(text, h.view(), new Set([KITCHEN, LIVING, BATH] as string[])).map((n) => [n.name, n.place]);
  assert.deepEqual(read('Play Dinner Jazz in the kitchen, please'), [
    ['dinner jazz in the kitchen', null],
    ['dinner jazz', [KITCHEN]],
  ]);
  assert.deepEqual(read('play dinner jazz from my favourites'), [['dinner jazz', null]]);
  assert.deepEqual(read('start the vacuum'), []);
  assert.deepEqual(read('do you like jazz?'), []);
  assert.deepEqual(
    ['pause Spotify', 'play jazz on the Spotify app in the kitchen', 'play jazz'].map(withoutSpotify),
    ['pause', 'play jazz in the kitchen', null],
  );
});

test('house.media.favourite: it plays in the room that was named, and what is called like nothing goes to the model', async (t) => {
  const h = await musicHouse(t);
  h.saved.titles = ['Dinner Jazz'];
  assert.equal(await h.hears('play dinner jazz in the kitchen'), true);
  assert.deepEqual(h.did, [[KITCHEN, { favourite: 'dinner jazz' }]]);
  assert.match(h.last().body.line, /^“Kitchen speaker”: “dinner jazz”/);
  assert.equal(await h.hears('play chess with me'), false);
  assert.equal(
    await h.hears('play dinner jazz on Spotify in the bath'),
    true,
    'it is saved, so Sonos plays it',
  );
  assert.deepEqual(h.did.slice(1), [[BATH, { favourite: 'dinner jazz' }]]);
  assert.equal(h.saved.refused, 0);
});

test('house.media.spotify: whoever wants Spotify from the bot hears why not, and what plays on a speaker can be paused', async (t) => {
  const h = await musicHouse(t);
  for (const words of [
    'play some jazz on Spotify',
    'play Spotify',
    'pause Spotify',
    'skip this song on Spotify',
  ])
    assert.equal(await h.hears(words), true, words);
  assert.deepEqual([h.saved.refused, h.did], [4, []]);
  assert.equal(await h.hears('What does Spotify cost?'), false);
  h.is(1, { play: 'playing' });
  await h.clock.advance(20);
  assert.equal(await h.hears('pause Spotify'), true);
  assert.deepEqual([h.saved.refused, h.did], [4, [[KITCHEN, 'paused']]]);
});
