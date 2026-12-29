import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, HousePart, Json } from '@xinu/proto';
import { FakeHousehold, type FakeSpeaker } from '../../../fakes/house/index.ts';
import type { NearQuestion } from '../../src/house/accounts.ts';
import { Sonos } from '../../src/house/makers/sonos/index.ts';
import type { AskPlayer } from '../../src/house/makers/sonos/player.ts';
import { ByNear } from '../../src/house/near-way.ts';
import { volumeIn } from '../../src/house/volume.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import { nearHere } from './support/near-here.ts';
import { call, says } from './support/own.ts';
import { act, now, withHouse } from './support/with-daemon.ts';

async function paired(t: TestContext) {
  const { d, home } = await withHouse(t, [], nearHere());
  const speakers = new FakeHousehold();
  t.after(speakers.close);
  const kitchen = speakers.speaker('Kitchen');
  const study = speakers.speaker('Study');
  const bath = speakers.speaker('Bath');
  speakers.joins(study, kitchen);
  speakers.joins(bath, kitchen);
  study.volume = 85;
  bath.volume = 90;
  const answer = speakers.answer.bind(speakers);
  // A SOAP refusal, with the volume still readable.
  speakers.answer = (ref, action, body) =>
    answer(ref, ref === bath.ref && action === 'SetVolume' ? 'Unsupported' : action, body);
  for (const s of speakers.speakers) home.others.add(await speakers.on(s));
  const candidate = `sonos:${kitchen.ref}`;
  await d.host.port('house').find();
  await until('the speaker is heard', () => now(d).candidates.some((c) => c.key === candidate));
  const body = { clientOpId: randomUUID(), proof: {}, candidate };
  const added = await d.phone.call('POST', '/house/pair', body);
  if (added['state'] === 'pairing') await until('the speakers are paired', () => now(d).parts.length === 3);
  else assert.equal(added['state'], 'added');
  const part = (s: FakeSpeaker): HousePart =>
    now(d).parts.find((p) => p.name === `${s.name} speaker`) ?? assert.fail(s.name);
  const shown = () => volumeIn(part(study).state.find((s) => s.ability === 'media')?.value);
  assert.equal(shown(), 85);
  // A bot may use this connection only once the owner has tried it.
  const tap = (value: Json) =>
    act<HouseActAnswer>(d, { part: part(kitchen).id, ability: 'media', value, tTap: Date.now() });
  assert.equal((await tap({ volume: 20 })).outcomes[0]?.result, 'confirmed');
  const start = async (value = 'playing') => {
    const args = { parts: [part(kitchen).id], ability: 'media', value };
    d.script.add(call('tool_call', { op: 'call', name: 'house', operation: 'act', args }), says('Checked.'));
    const state = await d.ask(await d.thread(), 'Could you try the Kitchen speaker for me?');
    // Music is done on the owner's own wish, and the bot asks for no approval (R-709).
    assert.equal(state, 'succeeded', d.lines.slice(-5).join(''));
    const sql = "SELECT state, receipt_level, receipt FROM actions WHERE tool = 'house' ORDER BY id DESC";
    return d.rows(sql)[0];
  };
  return { d, speakers, kitchen, study, bath, shown, start, tap };
}

test('daemon.house_speakers: a start that the owner wished for and that only turned down another room has a receipt and refreshes it', async (t) => {
  const { d, kitchen, study, bath, shown, start, tap } = await paired(t);
  const partial = await start();
  assert.ok(study.volume <= 50);
  assert.deepEqual([bath.volume, kitchen.play, kitchen.asked.includes('Play')], [90, 'STOPPED', false]);
  assert.equal(partial?.['receipt_level'], 'submitted');
  const receipt = JSON.parse(String(partial?.['receipt'])) as { ref: unknown };
  assert.deepEqual(receipt.ref, { confirmed: 0, of: 1 });
  await until('the tile has the lower volume', () => shown() === study.volume);
  const [row] = d.rows("SELECT id FROM house_log WHERE cause LIKE 'bot:%' ORDER BY id DESC");
  const outcome = d.host.port('house').acts.outcomeOf(Number(row?.['id']));
  assert.equal(outcome?.result, 'failed');
  assert.match(outcome.words ?? '', /turned down Study speaker/);
  assert.match(outcome.words ?? '', /Bath speaker stayed too loud/);

  // The study is now within its limit. This time nothing changed.
  const refused = await start();
  assert.deepEqual([refused?.['state'], refused?.['receipt_level']], ['failed', null]);
  assert.equal(study.asked.filter((a) => a.startsWith('SetVolume')).length, 1);

  // When the room that was tapped refuses, wait for the other room's answer too.
  study.volume = 81;
  bath.volume = 20;
  kitchen.volume = 90;
  kitchen.lies = true;
  const response = await tap('radio');
  assert.equal(response.code, 'house_refused');
  assert.equal(response.outcomes[0]?.result, 'failed');
  assert.equal(response.words, response.outcomes[0]?.words);
  assert.match(response.words ?? '', /Study speaker/);
  assert.match(response.words ?? '', /Kitchen speaker/);
  assert.equal(
    kitchen.asked.some((a) => a.startsWith('SetAVTransportURI')),
    false,
  );
  assert.equal(study.volume, 50);
});

test('daemon.house_speakers: a Next that the owner wished for at the last title reports and refreshes the quieter room', async (t) => {
  const { d, kitchen, study, bath, shown, start } = await paired(t);
  kitchen.at = kitchen.tracks.length - 1;
  bath.volume = 20;
  const action = await start('next');
  assert.equal(kitchen.asked.filter((a) => a === 'Next').length, 1);
  assert.ok(study.volume < 85);
  assert.equal(action?.['receipt_level'], 'submitted');
  const receipt = JSON.parse(String(action?.['receipt'])) as { ref: unknown };
  assert.deepEqual(receipt.ref, { confirmed: 0, of: 1 });
  const [row] = d.rows("SELECT id FROM house_log WHERE cause LIKE 'bot:%' ORDER BY id DESC");
  const outcome = d.host.port('house').acts.outcomeOf(Number(row?.['id']));
  assert.equal(outcome?.result, 'failed');
  assert.match(outcome.words ?? '', /turned down Study speaker/);
  assert.match(outcome.words ?? '', /next|skip/i);
  await until('the other room reflects the change after Next', () => shown() === study.volume);
});

for (const [value, read, write] of [
  ['next', 'GetPositionInfo', 'Next'],
  ['paused', 'GetTransportInfo', 'Pause'],
] as const)
  test(`daemon.house_speakers: excluding a follower during ${read} blocks ${write}`, async (t) => {
    const { d, speakers, kitchen, study, tap } = await paired(t);
    kitchen.play = 'PLAYING';
    const held = Promise.withResolvers<void>();
    let waiting = false;
    t.mock.method(ByNear.prototype, 'ask', async (thing: string, { soap }: NearQuestion) => {
      const action = /#(\w+)"$/.exec(soap?.action ?? '')?.[1] ?? '';
      const ref = thing.slice('sonos:'.length);
      const reply = speakers.answer(ref, action, soap?.body ?? '');
      if (ref === kitchen.ref && action === read) {
        waiting = true;
        await held.promise;
      }
      return reply;
    });
    const answer = tap(value);
    try {
      await until(`${read} is in flight`, () => waiting);
      const key = encodeURIComponent(`sonos:${study.ref}`);
      await d.phone.change('PATCH', `/house/candidates/${key}`, { notMine: true });
    } finally {
      held.resolve();
    }
    const [outcome] = (await answer).outcomes;
    assert.equal(kitchen.asked.includes(write), false);
    assert.equal(outcome?.result, 'refused');
    assert.deepEqual([kitchen.play, kitchen.at], ['PLAYING', 0]);
  });

test('house.sonos.group: a refusal of the first room waits for the other volumes, even with a long list', async () => {
  const home = new FakeHousehold();
  const lead = home.speaker('Kitchen', { volume: 80 });
  for (let i = 0; i < 12; i++) home.joins(home.speaker(`Room ${i} with a long name`, { volume: 85 }), lead);
  const ask: AskPlayer = (ref, { soap }) => {
    const action = /#(\w+)"$/.exec(soap?.action ?? '')?.[1] ?? '';
    const refuses = ref === lead.ref && action === 'SetVolume';
    return Promise.resolve(home.answer(ref, refuses ? 'Unsupported' : action, soap?.body ?? ''));
  };
  const end = await new Sonos(new FakeClock()).act(ask, {
    ref: lead.ref,
    value: 'next',
    allowed: (ref) => ({ name: home.of(ref).name, most: 40 }),
  });
  assert.deepEqual([end.result, end.others, lead.asked.includes('Next')], ['failed', true, false]);
  assert.ok(home.speakers.slice(1).every((s) => s.volume === 40));
  assert.match(end.words ?? '', /Kitchen/);
  assert.match(end.words ?? '', /12/);
  assert.ok((end.words ?? '').length <= 300);
});

test('house.sonos.group: a missing volume readback after a write is no proof that nothing changed', async () => {
  const home = new FakeHousehold();
  const lead = home.speaker('Kitchen');
  const room = home.speaker('Study', { volume: 75 });
  home.joins(room, lead);
  const ask: AskPlayer = (ref, { soap }) => {
    const action = /#(\w+)"$/.exec(soap?.action ?? '')?.[1] ?? '';
    if (ref === room.ref && action === 'GetVolume' && room.volume === 40)
      return Promise.resolve({ status: 403, body: '' });
    return Promise.resolve(home.answer(ref, action, soap?.body ?? ''));
  };
  const end = await new Sonos(new FakeClock()).act(ask, {
    ref: lead.ref,
    value: 'playing',
    allowed: (ref) => ({ name: home.of(ref).name, most: 40 }),
  });
  assert.deepEqual([end.result, end.others, room.volume, lead.play], ['failed', true, 40, 'STOPPED']);
  assert.match(end.words ?? '', /Study/);
  assert.match(end.words ?? '', /may have/);
});
