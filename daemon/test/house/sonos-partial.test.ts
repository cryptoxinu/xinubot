import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { HousePart } from '@xinu/proto';
import { FakeHousehold, type FakeSpeaker } from '../../../fakes/house/index.ts';
import { volumeIn } from '../../src/house/volume.ts';
import { until } from '../support/model-lab.ts';
import { nearHere } from './support/near-here.ts';
import { call, says, signs } from './support/own.ts';
import { now, withHouse } from './support/with-daemon.ts';

test('daemon.house_speakers: an approved start that only turned down another room has a receipt and refreshes it', async (t) => {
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
  const args = { parts: [part(kitchen).id], ability: 'media', value: 'playing' };
  const start = async () => {
    d.script.add(call('tool_call', { op: 'call', name: 'house', operation: 'act', args }), says('Checked.'));
    const state = await d.ask(await d.thread(), 'Could you try the Kitchen speaker for me?');
    assert.equal(state, 'needs_owner', d.lines.slice(-5).join(''));
    await signs(d);
    return d.rows("SELECT state, receipt_level FROM actions WHERE tool = 'house' ORDER BY id DESC")[0];
  };
  const partial = await start();
  assert.ok(study.volume <= 50);
  assert.deepEqual([bath.volume, kitchen.play, kitchen.asked.includes('Play')], [90, 'STOPPED', false]);
  assert.equal(partial?.['receipt_level'], 'submitted');
  await until('the tile has the lower volume', () => shown() === study.volume);
  const [row] = d.rows("SELECT id FROM house_log WHERE cause LIKE 'bot:%' ORDER BY id DESC");
  const outcome = d.host.port('house').acts.outcomeOf(Number(row?.['id']));
  assert.equal(outcome?.result, 'failed');
  assert.match(outcome.words ?? '', /Study speaker/);
  assert.match(outcome.words ?? '', /Bath speaker/);

  // The study is now within its limit. This time nothing changed.
  const refused = await start();
  assert.deepEqual([refused?.['state'], refused?.['receipt_level']], ['failed', null]);
  assert.equal(study.asked.filter((a) => a.startsWith('SetVolume')).length, 1);
});
