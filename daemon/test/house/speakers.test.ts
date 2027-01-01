import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { HouseActAnswer, HouseCard, HousePairAnswer, HousePart, Json } from '@xinu/proto';
import { FakeHousehold, type FakeSpeaker } from '../../../fakes/house/index.ts';
import { insertRow } from '../../src/connections/rows.ts';
import type { Connections } from '../../src/connections/service.ts';
import type { XinuError } from '../../src/errors.ts';
import { driverOf } from '../../src/house/accounts.ts';
import type { Cause } from '../../src/house/acts.ts';
import { adoptFrom } from '../../src/house/adopting.ts';
import { SONOS } from '../../src/house/makers/sonos/index.ts';
import { asTold, isTold } from '../../src/house/model.ts';
import { ByNear } from '../../src/house/near-way.ts';
import { givenUp } from '../../src/house/nears.ts';
import type { NearSide } from '../../src/house/ports.ts';
import { simulatedNear } from '../../src/house/simulated-host.ts';
import { idMaker } from '../../src/ids.ts';
import { app } from '../support/connections-journey.ts';
import { until } from '../support/model-lab.ts';
import { fakeHouse } from './support/fake-house.ts';
import { nearHere } from './support/near-here.ts';
import { call, says } from './support/own.ts';
import { act, now, view, withHouse } from './support/with-daemon.ts';

/** What finds the speakers may have to start anew first, and on a busy machine that takes its time. */
const HEALS_MS = 60_000;

type Media = { play?: string; volume?: number; title?: string; radio?: boolean; with?: string[] };

/**
 * The daemon at home with speakers that a test plays. `near`: what speaks to each of them. The first test has the program
 * that ships, in a process for each speaker.
 */
async function speakersAtHome(t: TestContext, names: readonly string[], near: NearSide = nearHere()) {
  const { d, home, leaves, comes } = await withHouse(t, [], near);
  const sonos = new FakeHousehold();
  t.after(sonos.close);
  const all = names.map((name) => sonos.speaker(name));
  for (const s of all) home.others.add(await sonos.on(s));
  const keyOf = (s: FakeSpeaker): string => `sonos:${s.ref}`;
  await d.host.port('house').find();
  await until('the speakers are heard', () =>
    all.every((s) => now(d).candidates.some((c) => c.key === keyOf(s))),
  );
  const [first] = all as [FakeSpeaker];
  /** The owner taps one of them in the list of what is heard. */
  const adds = async (s = first): Promise<HousePairAnswer> => {
    const body = { clientOpId: randomUUID(), proof: {}, candidate: keyOf(s) };
    for (;;) {
      const said = (await d.phone.call('POST', '/house/pair', body)) as unknown as HousePairAnswer;
      if (said.state !== 'pairing') return said;
      await setTimeout(100);
    }
  };
  const part = (s: FakeSpeaker): HousePart =>
    now(d).parts.find((p) => p.name.startsWith(s.name)) ?? assert.fail(`${s.name} is not in the house`);
  const media = (s: FakeSpeaker): Media =>
    (part(s).state.find((x) => x.ability === 'media')?.value ?? {}) as Media;
  const lines = (): string[] =>
    d
      .rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY id")
      .map((c) => (JSON.parse(String(c['body'])) as HouseCard).line);
  return {
    ...{ d, home, leaves, comes, sonos, all, keyOf, adds, part, media, lines },
    exclude: (s: FakeSpeaker) =>
      d.phone.change('PATCH', `/house/candidates/${encodeURIComponent(keyOf(s))}`, { notMine: true }),
    /** A tap on the tile. */
    async taps(s: FakeSpeaker, value: Json) {
      const said = await act<HouseActAnswer>(d, {
        part: part(s).id,
        ability: 'media',
        value,
        tTap: Date.now(),
      });
      return said.outcomes[0];
    },
    /** "Undo" on the newest card. */
    async undoes() {
      const [card] = d.rows("SELECT id FROM cards WHERE kind = 'house' ORDER BY id DESC LIMIT 1");
      await d.phone.change('POST', `/cards/${String(card?.['id'])}/answer`, {
        answer: { action: 'undo' },
        until: d.host.clock.now() + 60_000,
      });
    },
    /** The app looks at this one, as when its tile is opened. */
    looks: (s: FakeSpeaker) => d.phone.change('POST', '/house/read', { part: part(s).id }),
  };
}

test('daemon.house_speakers: one tap adds every room, and the four sentences move the music with no request to a model', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Living room'], simulatedNear());
  const { d } = h;
  const [kitchen, living] = h.all as [FakeSpeaker, FakeSpeaker];
  const heard = now(d).candidates.find((c) => c.key === `sonos:${kitchen.ref}`);
  assert.deepEqual([heard?.way, heard?.driver, heard?.shown], ['nothing', 'sonos', 'Kitchen']);
  assert.deepEqual(kitchen.asked, [], 'nothing is asked of it before somebody wants it');
  assert.deepEqual(await h.adds(), { state: 'added', words: 'Added: 2 speakers.' });

  const shown = now(d);
  assert.deepEqual(shown.rooms.map((r) => r.name).toSorted(), ['Kitchen', 'Living room']);
  assert.deepEqual(
    shown.candidates.filter((c) => c.driver === 'sonos'),
    [],
  );
  assert.deepEqual(h.part(kitchen).limits.plays, ['next', 'radio', 'together', 'step', 'favourite']);
  assert.deepEqual(
    (await app(d.phone).list()).accounts.map((a) => a.service),
    ['house_maker.sonos'],
  );

  const thread = await d.thread();
  const says = async (words: string): Promise<void> => {
    const { runId } = await d.phone.send(thread, words);
    assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  };
  await says('Play the radio in the kitchen');
  await until('the radio plays', () => kitchen.play === 'PLAYING');
  await until('the card says so', () => h.lines().at(-1) === '“Kitchen speaker”: the radio.');
  await until('the tile shows it', () => h.media(kitchen).title === 'Radio One');
  await says('quieter');
  await until('it is quieter', () => kitchen.volume === 14);
  await until('the card says how loud', () => h.lines().at(-1) === '“Kitchen speaker”: volume 14.');
  await says('the same in the living room');
  await until('it plays along', () => living.lead === kitchen.ref);
  await until('both tiles know it', () =>
    [kitchen, living].every((s) => h.media(s).with?.length === 1 && h.media(s).play === 'playing'),
  );
  h.sonos.stations.push({ title: 'Dinner Jazz', uri: 'x-rincon-cpcontainer:1006206cjazz' });
  h.sonos.lists.set('x-rincon-cpcontainer:1006206cjazz', [{ title: 'Blue one', by: 'A trio' }]);
  h.sonos.keepsGroup = true;
  await says('Play Dinner Jazz in the kitchen');
  await until('the playlist plays', () => h.media(kitchen).title === 'Blue one');
  await until(
    'the card says so',
    () => h.lines().at(-1)?.startsWith('“Kitchen speaker”: “dinner jazz”.') === true,
  );
  await says('pause everywhere');
  await until('nothing plays', () => kitchen.play === 'PAUSED_PLAYBACK');
  await until('both tiles are still', () => [kitchen, living].every((s) => h.media(s).play === 'paused'));
  assert.equal(kitchen.asked.filter((a) => a === 'Pause').length, 1);
  assert.equal(d.server.calls().length, 0);
});

test('daemon.house_speakers: a tile plays, skips and parts a room, and the hand of the owner goes above the limit', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Living room']);
  const [kitchen, living] = h.all as [FakeSpeaker, FakeSpeaker];
  h.sonos.joins(living, kitchen);
  await h.adds();
  assert.equal((await h.taps(kitchen, 'playing'))?.result, 'confirmed');
  // Its answer is lost: it is looked up, and the title goes one further and not two.
  kitchen.losesNext = true;
  assert.equal((await h.taps(living, 'next'))?.result, 'confirmed');
  assert.deepEqual([kitchen.at, kitchen.asked.filter((a) => a === 'Next').length], [1, 1]);
  await until('both show the title', () => h.all.every((s) => h.media(s).title === 'Second song'));

  assert.equal((await h.taps(living, 'alone'))?.result, 'confirmed');
  assert.deepEqual([living.lead, kitchen.play], [living.ref, 'PLAYING']);
  await until('the tiles are apart', () => h.all.every((s) => h.media(s).with?.length === 0));

  await h.taps(kitchen, { step: 3 });
  assert.equal(kitchen.volume, 30);
  await h.d.phone.change('PATCH', `/house/parts/${h.part(kitchen).id}`, { loudest: 30 });
  await h.taps(kitchen, { step: 3 });
  assert.equal(kitchen.volume, 45, '"louder" is theirs too, and the limit is for what begins by itself');
  await h.taps(kitchen, { volume: 90 });
  assert.equal(kitchen.volume, 90, 'and a number that they name counts as it is');
  await h.looks(kitchen);
  assert.equal(h.part(kitchen).limits.loudest, 30, 'a look at the speakers does not forget it');
  // Two at once: the later one counts.
  const both = [{ volume: 10 }, { volume: 22 }].map((v) => h.taps(kitchen, v));
  await Promise.all(both);
  await until('the later one counts', () => kitchen.volume === 22 && h.media(kitchen).volume === 22);
});

test('daemon.house_speakers: what plays along keeps to its own limit, each tap counts, and one on mute comes back no louder than it may', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Bath']);
  const [kitchen, bath] = h.all as [FakeSpeaker, FakeSpeaker];
  h.sonos.keepsGroup = true;
  await h.adds();
  await h.d.phone.change('PATCH', `/house/parts/${h.part(bath).id}`, { loudest: 20 });
  h.sonos.joins(bath, kitchen);
  for (const value of ['playing', 'radio']) {
    Object.assign(kitchen, { play: 'STOPPED', volume: 80 });
    bath.volume = 90;
    const done = await h.taps(kitchen, value);
    assert.equal(done?.result, 'confirmed', value);
    assert.match(done.words ?? '', /Kitchen speaker turned down to 50\./);
    assert.match(done.words ?? '', /Bath speaker turned down to 20\./);
    assert.deepEqual([kitchen.play, kitchen.volume, bath.volume], ['PLAYING', 50, 20], value);
  }
  Object.assign(kitchen, { play: 'STOPPED' });
  Object.assign(bath, { volume: 90, lies: true });
  const started = await h.taps(kitchen, 'playing');
  assert.deepEqual([started?.result, kitchen.play], ['confirmed', 'PLAYING']);
  assert.equal(started?.words, 'Bath speaker did not get quieter.');

  h.sonos.parts(bath);
  h.sonos.parts(kitchen);
  const tracks = ['One', 'Two', 'Three', 'Four'].map((title) => ({ title }));
  Object.assign(kitchen, { play: 'PLAYING', tracks, at: 0 });
  const both = await Promise.all([h.taps(kitchen, 'next'), h.taps(kitchen, 'next')]);
  assert.deepEqual([both.map((o) => o?.result), kitchen.at], [['confirmed', 'confirmed'], 2]);

  Object.assign(bath, { volume: 90, muted: true, lies: false });
  const back = await h.taps(bath, { step: 1 });
  assert.deepEqual([back?.result, bath.volume, bath.muted], ['confirmed', 20, false]);
  assert.equal(back?.words, 'Bath speaker was on mute, so it came back at 20. “Louder” goes above that.');
  await h.taps(bath, { step: 1 });
  assert.equal(bath.volume, 23);
});

for (const by of ['a bot on the order of the owner', 'a rule of theirs'])
  test(`daemon.house_speakers: ${by} is the first to use speakers that nobody has tried, and a bot by itself is not`, async (t) => {
    const h = await speakersAtHome(t, ['Kitchen']);
    const [kitchen] = h.all as [FakeSpeaker];
    await h.adds();
    assert.equal(h.part(kitchen).untried, true);
    const { id } = h.part(kitchen);
    const house = h.d.host.port('house');
    const starts = async (cause: Cause) => {
      const targets = [{ part: id, ability: 'media' as const, value: 'playing' }];
      return (await house.ended(h.d.store.tx((x) => house.start(x, targets, cause))))[0];
    };
    const alone = await starts('bot:gone');
    assert.deepEqual([alone?.result, kitchen.play], ['refused', 'STOPPED']);
    assert.match(alone?.words ?? '', /^Nobody has tried Kitchen speaker yet\./);

    if (by === 'a rule of theirs') assert.equal((await starts('rule:evening'))?.result, 'confirmed');
    else {
      const args = { parts: [id], ability: 'media', value: 'playing' };
      h.d.script.add(
        call('tool_call', { op: 'call', name: 'house', operation: 'act', args }),
        says('It plays.'),
      );
      const state = await h.d.ask(await h.d.thread(), 'Could you try the Kitchen speaker for me?');
      assert.equal(state, 'succeeded', h.d.lines.slice(-5).join(''));
      await until('the card says that and no more', () => h.lines().at(-1) === '“Kitchen speaker”: playing.');
    }
    assert.deepEqual([kitchen.play, h.part(kitchen).untried], ['PLAYING', undefined]);
  });

test('daemon.house_speakers: a room that does not answer holds nothing back that the owner or a rule of theirs starts, and holds a bot back that acts by itself', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Bath']);
  const [kitchen, bath] = h.all as [FakeSpeaker, FakeSpeaker];
  h.sonos.joins(bath, kitchen);
  await h.adds();
  // The owner tries the account before a rule may use it.
  assert.equal((await h.taps(kitchen, 'playing'))?.result, 'confirmed');
  bath.isSilent = true;
  const note = "I couldn't check how loud Bath speaker is.";
  const thread = await h.d.thread();
  const stops = (): void => void (kitchen.play = 'PAUSED_PLAYBACK');

  stops();
  assert.equal(await h.d.ask(thread, 'Play the music in the kitchen'), 'succeeded');
  await until('it plays', () => kitchen.play === 'PLAYING');
  await until('the card says so', () => h.lines().at(-1)?.includes(note) === true);
  assert.match(h.lines().at(-1) ?? '', /^“Kitchen speaker”: playing\./);

  stops();
  const tapped = await h.taps(kitchen, 'playing');
  assert.deepEqual([tapped?.result, tapped?.words, kitchen.play], ['confirmed', note, 'PLAYING']);

  stops();
  const targets = [{ part: h.part(kitchen).id, ability: 'media' as const, value: 'playing' }];
  const house = h.d.host.port('house');
  const starts = async (cause: Cause) =>
    (await house.ended(h.d.store.tx((x) => house.start(x, targets, cause))))[0];
  const ruled = await starts('rule:evening');
  assert.deepEqual([ruled?.result, ruled?.words, kitchen.play], ['confirmed', note, 'PLAYING']);

  stops();
  const alone = await starts('bot:gone');
  assert.deepEqual([alone?.result, kitchen.play], ['refused', 'PAUSED_PLAYBACK']);
  assert.match(alone?.words ?? '', /Bath speaker .* So I started nothing\.$/);

  // One that is there and stays loud holds a rule back too.
  Object.assign(bath, { isSilent: false, volume: 90, lies: true });
  const loud = await starts('rule:night');
  assert.deepEqual([loud?.result, kitchen.play], ['refused', 'PAUSED_PLAYBACK']);
});

test('daemon.house_speakers: a room that a play turned down is named, and "Undo" turns it up again once the music is still', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Bath']);
  const [kitchen, bath] = h.all as [FakeSpeaker, FakeSpeaker];
  h.sonos.joins(bath, kitchen);
  bath.volume = 80;
  await h.adds();
  const thread = await h.d.thread();
  assert.equal(await h.d.ask(thread, 'Play the music in the kitchen'), 'succeeded');
  await until(
    'the card names it',
    () => h.lines().at(-1)?.includes('Bath speaker turned down to 50.') === true,
  );
  assert.deepEqual([kitchen.play, bath.volume], ['PLAYING', 50]);

  let playedAt: string | undefined;
  const answer = h.sonos.answer.bind(h.sonos);
  h.sonos.answer = (ref, action, body) => {
    if (ref === bath.ref && action === 'SetVolume') playedAt = kitchen.play;
    return answer(ref, action, body);
  };
  await h.undoes();
  await until('it is as loud as it was', () => bath.volume === 80);
  assert.equal(playedAt, 'PAUSED_PLAYBACK', 'it did not get loud while the music went on');
  await until('the card says so', () => /^Set back/.test(h.lines().at(-1) ?? ''));
});

for (const [how, moves] of [
  ['plays with another room by then', 'group'],
  ['was set to something else since', 'volume'],
  ['was set back to the lowered level by the owner', 'same'],
  ['leaves the group while the music stops', 'late'],
  ['was turned by hand since, which nothing here has heard', 'hand'],
] as const)
  test(`daemon.house_speakers: "Undo" leaves the volume of a room that ${how}, and says so`, async (t) => {
    const h = await speakersAtHome(t, ['Kitchen', 'Bath', 'Living room']);
    const [kitchen, bath, living] = h.all as [FakeSpeaker, FakeSpeaker, FakeSpeaker];
    h.sonos.joins(bath, kitchen);
    bath.volume = 80;
    await h.adds();
    assert.equal(await h.d.ask(await h.d.thread(), 'Play the music in the kitchen'), 'succeeded');
    await until('the card names it', () => h.lines().at(-1)?.includes('turned down to 50.') === true);
    living.play = 'PLAYING';
    if (moves === 'group') {
      h.sonos.joins(bath, living);
      await h.looks(bath);
      await until('the tile says so', () => h.media(bath).with?.[0] === h.part(living).id);
    } else if (moves === 'volume' || moves === 'same') {
      assert.equal((await h.taps(bath, { volume: 40 }))?.result, 'confirmed');
      // The level alone cannot tell Undo that the owner chose it after the room was turned down.
      if (moves === 'same') assert.equal((await h.taps(bath, { volume: 50 }))?.result, 'confirmed');
    } else if (moves === 'hand') bath.volume = 30;
    else {
      const answer = h.sonos.answer.bind(h.sonos);
      h.sonos.answer = (ref, action, body) => {
        const said = answer(ref, action, body);
        if (action === 'Pause') h.sonos.joins(bath, living);
        return said;
      };
    }
    await h.undoes();
    await until('the music is still', () => kitchen.play === 'PAUSED_PLAYBACK');
    const line = 'Set back as it was. Bath speaker keeps the volume that it has now.';
    await until('Undo has finished', () => h.lines().at(-1)?.startsWith('Set back') === true);
    assert.equal(bath.volume, moves === 'volume' ? 40 : moves === 'hand' ? 30 : 50);
    assert.equal(h.lines().at(-1), line);
  });

test('daemon.house_speakers: the level that the owner has set stays when they only start the music, and "louder" goes up from it', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Bath']);
  const [kitchen, bath] = h.all as [FakeSpeaker, FakeSpeaker];
  h.sonos.joins(bath, kitchen);
  await h.adds();
  const thread = await h.d.thread();
  assert.equal(await h.d.ask(thread, 'Set the volume in the kitchen to 80'), 'succeeded');
  await until('it is so loud', () => kitchen.volume === 80);
  await until('the card says the number', () => h.lines().at(-1) === '“Kitchen speaker”: volume 80.');
  assert.equal((await h.taps(bath, { volume: 70 }))?.result, 'confirmed');
  const played = await h.taps(kitchen, 'playing');
  assert.deepEqual([played?.result, played?.words], ['confirmed', undefined]);
  assert.deepEqual([kitchen.play, kitchen.volume, bath.volume], ['PLAYING', 80, 70]);
  assert.equal(await h.d.ask(thread, 'a bit quieter'), 'succeeded');
  await until('the kitchen alone is quieter', () => kitchen.volume === 68);
  assert.equal(await h.d.ask(thread, 'a bit louder'), 'succeeded');
  await until('it is louder, above the limit too', () => kitchen.volume === 78);
  await until('the card says no more than that', () => h.lines().at(-1) === '“Kitchen speaker”: volume 78.');
  assert.equal(bath.volume, 70);
});

test('daemon.house_speakers: two taps at once add them once, and one that is not theirs stays out with its household', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Living room']);
  const [kitchen, living] = h.all as [FakeSpeaker, FakeSpeaker];
  const next = new FakeHousehold(2);
  t.after(next.close);
  const theirs = next.speaker('Next door');
  next.speaker('Their hall');
  for (const s of next.speakers) h.home.others.add(await next.on(s));
  await h.d.host.port('house').find();
  await until('they are heard as well', () =>
    next.speakers.every((s) => now(h.d).candidates.some((c) => c.key === h.keyOf(s))),
  );
  await h.exclude(theirs);
  const ends = await Promise.all([h.adds(kitchen), h.adds(living)]);
  assert.deepEqual(
    ends.map((e) => e.state),
    ['added', 'added'],
  );
  const names = (): string[] =>
    now(h.d)
      .parts.map((p) => p.name)
      .toSorted();
  assert.deepEqual(names(), ['Kitchen speaker', 'Living room speaker']);
  assert.equal((await app(h.d.phone).list()).accounts.length, 1);
  await h.looks(kitchen);
  assert.deepEqual(names(), ['Kitchen speaker', 'Living room speaker']);
  assert.deepEqual(theirs.asked, [], 'it was asked nothing');
});

test('daemon.house_speakers: an excluded leader is never asked, even through its follower', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Hall']);
  const [kitchen, hall] = h.all as [FakeSpeaker, FakeSpeaker];
  h.sonos.joins(kitchen, hall);
  await h.exclude(hall);
  assert.deepEqual(await h.adds(kitchen), { state: 'added', words: 'Added: 1 speaker.' });
  await h.looks(kitchen);
  assert.deepEqual(hall.asked, [], 'neither discovery nor a later look asks the leader');
  assert.equal((await h.adds(hall)).state, 'failed', 'a stale tap cannot override the mark');
  assert.equal((await h.taps(kitchen, 'playing'))?.result, 'refused');
  assert.equal((await h.taps(kitchen, { volume: 12 }))?.result, 'confirmed');
  assert.deepEqual([kitchen.volume, hall.play, hall.asked], [12, 'STOPPED', []]);
});

test('house.sonos: an owned follower can report sound alone and a volume tap keeps playback unknown', () => {
  const sound = { volume: 0, muted: true };
  assert.equal(isTold('media', sound), true);
  assert.deepEqual(asTold('media', { volume: 12 }, { volume: 17 }), { volume: 12 });
  const invalid: Json[] = [
    {},
    { muted: true },
    { volume: -1 },
    { volume: 101 },
    { volume: 0.5 },
    { volume: 17, muted: 1 },
    { volume: 17, play: 'unknown' },
    { volume: 17, title: 'Song' },
  ];
  for (const value of invalid) assert.equal(isTold('media', value), false, JSON.stringify(value));
});

test('daemon.house_speakers: an owned follower unmutes without guessing what plays', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Hall']);
  const [kitchen, hall] = h.all as [FakeSpeaker, FakeSpeaker];
  h.sonos.joins(kitchen, hall);
  kitchen.volume = 17;
  await h.exclude(hall);
  assert.equal((await h.adds(kitchen)).state, 'added');
  const checkView = async (expected: Json) => {
    const { parts } = await view(h.d);
    const [part] = parts;
    assert.equal(parts.length, 1);
    assert.ok(part?.name === 'Kitchen speaker' && part.limits.plays);
    const media = part.state.find((s) => s.ability === 'media');
    assert.deepEqual(media?.value, expected, 'the paired view offers the volume control');
    assert.equal(part.reach, 'ok');
  };
  await checkView({ volume: 17 });
  assert.equal((await h.taps(kitchen, { volume: 12 }))?.result, 'confirmed');
  await checkView({ volume: 12 });
  Object.assign(kitchen, { volume: 0, muted: true });
  await h.looks(kitchen);
  await checkView({ volume: 0, muted: true });
  assert.equal((await h.taps(kitchen, { volume: 12 }))?.result, 'confirmed');
  assert.deepEqual([kitchen.volume, kitchen.muted], [12, false]);
  await checkView({ volume: 12 });
  assert.deepEqual(hall.asked, []);
});

test('daemon.house_speakers: an excluded coordinator absent from members blocks separation', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Hall']);
  const [kitchen, hall] = h.all as [FakeSpeaker, FakeSpeaker];
  h.sonos.joins(kitchen, hall);
  await h.exclude(hall);
  assert.equal((await h.adds(kitchen)).state, 'added');
  const answer = h.sonos.answer.bind(h.sonos);
  h.sonos.answer = (ref, action, body) => {
    const told = answer(ref, action, body);
    if (action !== 'GetZoneGroupState') return told;
    return { ...told, body: told.body.replace(`UUID=&quot;${hall.ref}&quot;`, '') };
  };
  const outcome = await h.taps(kitchen, 'alone');
  assert.equal(kitchen.asked.includes('BecomeCoordinatorOfStandaloneGroup'), false);
  assert.equal(outcome?.result, 'refused');
  assert.equal(kitchen.lead, hall.ref);
  assert.deepEqual(hall.asked, []);
});

test('daemon.house_speakers: an excluded follower cannot be turned down or started with the group', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Hall', 'Bath']);
  const [kitchen, hall, bath] = h.all as [FakeSpeaker, FakeSpeaker, FakeSpeaker];
  await h.exclude(hall);
  await h.adds(kitchen);
  h.sonos.joins(hall, kitchen);
  h.sonos.joins(bath, kitchen);
  hall.volume = 90;
  await h.looks(kitchen);
  for (const value of ['playing', 'radio', 'next'])
    assert.equal((await h.taps(bath, value))?.result, 'refused', value);
  assert.deepEqual([hall.asked, hall.volume, kitchen.play, kitchen.at], [[], 90, 'STOPPED', 0]);
  kitchen.play = 'PLAYING';
  for (const value of ['next', 'paused']) assert.equal((await h.taps(bath, value))?.result, 'refused', value);
  assert.deepEqual([hall.asked, kitchen.play, kitchen.at], [[], 'PLAYING', 0]);
  h.sonos.parts(hall);
  kitchen.play = 'STOPPED';
  assert.equal((await h.taps(bath, 'playing'))?.result, 'confirmed');
});

test('daemon.house_speakers: an excluded known speaker stays silent on refresh and on a stale tap', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Hall']);
  const [kitchen, hall] = h.all as [FakeSpeaker, FakeSpeaker];
  await h.adds();
  const [account] = (await app(h.d.phone).list()).accounts;
  await h.exclude(hall);
  const before = hall.asked.length;
  h.sonos.joins(kitchen, hall);
  await h.looks(kitchen);
  assert.equal((await h.taps(kitchen, 'next'))?.result, 'refused');
  assert.equal((await h.taps(hall, { volume: 12 }))?.result, 'refused');
  assert.deepEqual(hall.asked.slice(before), []);
  assert.equal((await app(h.d.phone).list()).accounts[0]?.id, account?.id);
});

test('daemon.house_speakers: topology alone adds nothing and leaves the speaker available to retry', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen']);
  const [kitchen] = h.all as [FakeSpeaker];
  // It names its group, but its own volume is unreadable.
  kitchen.volume = NaN;
  const answer = await h.adds();
  assert.ok(kitchen.asked.includes('GetZoneGroupState') && kitchen.asked.includes('GetVolume'));
  assert.equal(answer.state, 'no_answer');
  const a = app(h.d.phone);
  assert.deepEqual([now(h.d).parts, (await a.list()).accounts], [[], []]);
  assert.ok(now(h.d).candidates.some((c) => c.key === h.keyOf(kitchen)));
  kitchen.volume = 20;
  assert.equal((await h.adds()).state, 'added');
  const [account] = (await a.list()).accounts;
  const { id } = h.part(kitchen);
  kitchen.volume = NaN;
  await h.looks(kitchen);
  assert.equal(h.part(kitchen).id, id);
  assert.equal((await a.list()).accounts[0]?.id, account?.id);
});

test('daemon.house_speakers: what others change in the app of the maker, a new name, a pulled plug and another network heal by themselves', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen', 'Bath']);
  const [kitchen, bath] = h.all as [FakeSpeaker, FakeSpeaker];
  await h.adds();
  const { id } = h.part(kitchen);
  h.sonos.joins(bath, kitchen);
  kitchen.name = 'Dining room';
  await h.looks(bath);
  await until('the tiles show it', () => h.media(bath).with?.[0] === id);
  assert.equal(h.part(kitchen).id, id, 'under its new name it is the same speaker');

  // The plug is pulled: the tile says so, and the other one goes on.
  h.sonos.parts(bath);
  const old = kitchen.sign ?? assert.fail('it announces nothing');
  h.home.others.remove(old);
  await h.sonos.off(kitchen);
  const silent = await h.taps(kitchen, 'playing');
  assert.equal(silent?.result, 'no_answer');
  await until('its tile says that it is silent', () => h.part(kitchen).reach !== 'ok');
  assert.equal((await h.taps(bath, { volume: 25 }))?.result, 'confirmed');

  // It has power again, at another port. Nobody taps anything.
  h.home.others.add(await h.sonos.on(kitchen));
  await until('its tile is right again', () => h.part(kitchen).reach === 'ok', HEALS_MS);
  assert.equal((await h.taps(kitchen, 'playing'))?.result, 'confirmed');

  // Away from home nothing is sent to anything, and back at home it goes on.
  const { length } = kitchen.asked;
  h.leaves();
  await until('the server is away', () => now(h.d).place !== 'here');
  await assert.rejects(async () => {
    const said = await h.taps(kitchen, 'paused');
    if (said?.result !== 'confirmed') throw new Error(said?.words);
  });
  assert.equal(kitchen.asked.length, length);
  h.comes();
  await until('the server is at home', () => now(h.d).place === 'here');
  await until('the tile is right', () => h.part(kitchen).reach === 'ok', HEALS_MS);
});

test('daemon.house_speakers: silence of all of them adds nothing, and taking them away in Connections leaves no part and no question', async (t) => {
  const h = await speakersAtHome(t, ['Kitchen']);
  const [kitchen] = h.all as [FakeSpeaker];
  kitchen.isShut = true;
  const none = await h.adds();
  assert.equal(none.state, 'no_answer');
  assert.match(none.words, /None of the speakers answered/);
  const a = app(h.d.phone);
  assert.deepEqual([now(h.d).parts, (await a.list()).accounts], [[], []]);
  kitchen.isShut = false;
  assert.equal((await h.adds()).state, 'added');
  const [account] = (await a.list()).accounts;
  await h.d.phone.change('DELETE', `/accounts/${account?.id}`);
  await until('it is gone', () => now(h.d).parts.length === 0);
  await until('it can be added again', () =>
    now(h.d).candidates.some((c) => c.key === `sonos:${kitchen.ref}`),
  );
});

test('house.sonos.left: whoever leaves home while the speakers are asked has heard silence, and no account has failed', async (t) => {
  const asked: PromiseWithResolvers<never>[] = [];
  t.mock.method(ByNear.prototype, 'ask', () => {
    const one = Promise.withResolvers<never>();
    asked.push(one);
    return one.promise;
  });
  const failures: string[] = [];
  const connections = {
    use: (_: string, __: string, fn: (c: unknown, s: AbortSignal) => Promise<unknown>) =>
      fn({}, new AbortController().signal),
    noteSync: () => undefined,
    reportFailure: (_: string, reason: string) => void failures.push(reason),
  } as unknown as Connections;
  const h = await fakeHouse(t, { near: simulatedNear(), connections: () => connections });
  const newId = idMaker(h.clock);
  const account = newId('acc');
  h.store.tx((x) => {
    const now = h.clock.now();
    insertRow(x, h.clock, {
      ...{ id: account, space: 'personal', kind: 'house_maker', label: 'Sonos', state: 'ok', config: {} },
      connection: { service: 'house_maker.sonos', inForce: 1, since: now, deadlines: [] },
    });
    adoptFrom(
      x,
      { account, driver: driverOf(SONOS), maker: 'Sonos', limits: {}, kind: 'speaker', isNear: true },
      [
        {
          ...{ ref: 'RINCON_00000000010101400', name: 'Kitchen speaker', abilities: ['media'] },
          ...{ answers: true, states: [] },
        },
      ],
      { now, newId },
    );
  });
  const accounts = h.house.accounts ?? assert.fail('no maker accounts');
  const ask = async (): Promise<{ said: Promise<string> }> => {
    const { length } = asked;
    const said = accounts.read(account).then(
      () => 'an answer',
      (e: unknown) => (e as XinuError).code as string,
    );
    await until('it is asked', () => asked.length > length);
    return { said };
  };
  // The same silence at home is one of the account.
  const here = await ask();
  asked.at(-1)?.reject(givenUp());
  assert.deepEqual([await here.said, failures], ['house_no_answer', ['server_unreachable']]);
  const left = await ask();
  h.host.moves('cafe');
  asked.at(-1)?.reject(givenUp());
  assert.match(await left.said, /^house_(?:away|not_home)$/);
  assert.deepEqual(failures, ['server_unreachable'], 'nothing more is said of the account');
});

for (const isOpen of [false, true])
  test(`house.sonos.closed: a speaker is ${isOpen ? 'offered where the way to things at home is open' : 'counted and not offered where no way to it is open'}`, async (t) => {
    const ref = 'RINCON_00000000010101400';
    const h = await fakeHouse(t, isOpen ? { near: simulatedNear() } : {});
    await h.house.find();
    h.hears({ type: 'sonos', host: 'speaker', name: `${ref}@Kitchen`, port: 1443 });
    await h.clock.advance(5_000);
    const keys = h.view().candidates.map((c) => c.key);
    assert.deepEqual(keys, isOpen ? [`sonos:${ref}`] : []);
  });
