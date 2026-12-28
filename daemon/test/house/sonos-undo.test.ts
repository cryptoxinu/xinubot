import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseActAnswer, HouseCard } from '@xinu/proto';
import { FakeHousehold, inXml } from '../../../fakes/house/index.ts';
import { quietUntil } from '../../src/attention/quiet.ts';
import { until } from '../support/model-lab.ts';
import { nearHere } from './support/near-here.ts';
import { act, now, withHouse } from './support/with-daemon.ts';

const reports = [
  'missing room',
  'unknown companion',
  'missing coordinator',
  'standalone first',
  'standalone last',
  'contradictory refresh',
  'grouped twice then singleton with follower source',
  'rejoin by URI only',
  'rejoin by topology only',
  'singleton then follower source',
  'singleton then grouped',
  'overlapping volume',
  'standalone',
];
for (const report of reports) {
  test(`daemon.house_speakers: Undo after a night join, ${report}`, async (t) => {
    const { d, home } = await withHouse(t, [], nearHere());
    const sonos = new FakeHousehold();
    t.after(sonos.close);
    const kitchen = sonos.speaker('Kitchen');
    const own = kitchen.uri;
    const hall = sonos.speaker('Hall');
    const study = report.startsWith('rejoin by') ? sonos.speaker('Study') : undefined;
    if (study) sonos.joins(kitchen, study);
    for (const speaker of sonos.speakers) home.others.add(await sonos.on(speaker));
    const house = d.host.port('house');
    await house.find();
    await until(
      'all speakers are heard',
      () => now(d).candidates.filter((c) => c.driver === 'sonos').length === sonos.speakers.length,
    );
    await d.phone.change('POST', '/house/pair', { candidate: `sonos:${kitchen.ref}`, proof: {} });
    await until('all speakers are in Rooms', () => now(d).parts.length === sonos.speakers.length);
    const id = (name: string) =>
      now(d).parts.find((p) => p.name === `${name} speaker`)?.id ?? assert.fail(name);
    const play = { part: id('Hall'), ability: 'media', value: 'playing', tTap: d.host.clock.now() };
    assert.equal((await act<HouseActAnswer>(d, play)).outcomes[0]?.result, 'confirmed');

    const threadId = await d.thread();
    const night = () => d.store.readTx((r) => quietUntil(r, d.host.clock.now())) !== null;
    for (let i = 0; i < 24 && !night(); i++) d.setClock(60 * 60_000);
    assert.ok(night());
    // A volume readback omits the group. The confirmed membership must survive that tap.
    const loud = { part: id('Kitchen'), ability: 'media', value: { volume: 40 }, tTap: d.host.clock.now() };
    assert.equal((await act<HouseActAnswer>(d, loud)).outcomes[0]?.result, 'confirmed');
    const beforeJoin = kitchen.asked.length;
    const targets = [{ part: id('Kitchen'), ability: 'media' as const, value: { with: id('Hall') } }];
    const started = d.store.tx((x) => d.host.port('houseTalk').do(x, { threadId }, targets, 'rule:night'));
    const [join] = await house.ended(started);
    assert.equal(join?.result, 'confirmed', join?.words);
    assert.deepEqual([kitchen.lead, kitchen.volume], [hall.ref, 25]);

    // Only the group change is acknowledged without effect. A subsequent volume write would really sound.
    const separate = 'BecomeCoordinatorOfStandaloneGroup';
    const answer = sonos.answer.bind(sonos);
    const unknown = new FakeHousehold(2).speaker('Study').ref;
    let checked = false;
    const lateSingleton = report === 'grouped twice then singleton with follower source';
    let groupReads = 0;
    sonos.answer = (ref, action, body) => {
      if (study) {
        kitchen.lies = action === 'SetAVTransportURI';
        if (kitchen.lies && report === 'rejoin by URI only') kitchen.uri = `x-rincon:${study.ref}`;
        // The join had no effect. Even the subsequent refresh sees the requested group in topology.
        if (
          report === 'rejoin by topology only' &&
          action === 'GetZoneGroupState' &&
          kitchen.asked.includes(`SetAVTransportURI x-rincon:${study.ref}`)
        ) {
          kitchen.lead = study.ref;
          const stale = answer(ref, action, body);
          kitchen.lead = hall.ref;
          checked = true;
          return stale;
        }
        return answer(ref, action, body);
      }
      kitchen.lies = action === separate && report !== 'standalone';
      if (kitchen.asked.includes(separate) && (lateSingleton || report.startsWith('singleton'))) {
        if (action === 'GetZoneGroupState') {
          // The first two reads are the command readback and its final check. Then a refresh can ask any room.
          if (lateSingleton && ++groupReads <= 2) return answer(ref, action, body);
          if (!lateSingleton && (ref !== kitchen.ref || (checked && report === 'singleton then grouped')))
            return answer(ref, action, body);
          checked = true;
          kitchen.lead = kitchen.ref;
          const solo = answer(ref, action, body);
          kitchen.lead = hall.ref;
          return solo;
        }
        if (ref === kitchen.ref && action === 'GetMediaInfo' && report === 'singleton then grouped') {
          const source = answer(ref, action, body);
          return { ...source, body: source.body.replace(kitchen.uri, own) };
        }
        return answer(ref, action, body);
      }
      const told = answer(ref, action, body);
      if (action !== 'GetZoneGroupState' || !kitchen.asked.includes(separate)) return told;
      if (report === 'standalone' || report === 'overlapping volume') return told;
      if (report === 'missing coordinator')
        return { ...told, body: told.body.replace(`UUID=&quot;${hall.ref}&quot;`, '') };
      if (report === 'contradictory refresh' && !checked) {
        checked = true;
        return told;
      }
      if (['standalone first', 'standalone last', 'contradictory refresh'].includes(report)) {
        const solo = inXml(
          `<ZoneGroup Coordinator="${kitchen.ref}"><ZoneGroupMember UUID="${kitchen.ref}" ZoneName="Kitchen"/></ZoneGroup>`,
        );
        const first = report === 'standalone first';
        const edge = inXml(first ? '<ZoneGroups>' : '</ZoneGroups>');
        return { ...told, body: told.body.replace(edge, first ? edge + solo : solo + edge) };
      }
      const omitted = report === 'missing room' ? kitchen.ref : hall.ref;
      return { ...told, body: told.body.replaceAll(omitted, unknown) };
    };

    const [card] = d.rows("SELECT id FROM cards WHERE kind = 'house' AND thread_id = ?", threadId);
    const cardId = String(card?.['id']);
    const line = () => {
      const [row] = d.rows('SELECT body FROM cards WHERE id = ?', cardId);
      return (JSON.parse(String(row?.['body'])) as HouseCard).line;
    };
    await d.phone.change('POST', `/cards/${cardId}/answer`, {
      answer: { action: 'undo' },
      until: d.host.clock.now() + 60_000,
    });
    const overlaps = report === 'overlapping volume';
    if (overlaps) {
      // The speaker still reports the group. A second tap now gets a volume-only readback.
      await until(
        'the separation was acknowledged',
        () => kitchen.asked.includes(separate) && !house.acts.isOvertaken(loud.part, 'media', Infinity),
      );
      assert.equal(line(), 'Setting it back.');
      const quieter = { ...loud, value: { volume: 15 }, tTap: d.host.clock.now() };
      assert.equal((await act<HouseActAnswer>(d, quieter)).outcomes[0]?.result, 'confirmed');
    }
    await until('Undo has a terminal answer', () => line() !== 'Setting it back.');
    assert.ok(kitchen.asked.includes(study ? `SetAVTransportURI x-rincon:${study.ref}` : separate));
    if (lateSingleton || report.startsWith('singleton') || report === 'rejoin by topology only')
      assert.ok(checked);
    const writes = kitchen.asked.slice(beforeJoin).filter((a) => a.startsWith('SetVolume '));
    if (report === 'standalone') {
      assert.deepEqual(writes, ['SetVolume 25', 'SetVolume 40']);
      assert.deepEqual([kitchen.lead, kitchen.volume], [kitchen.ref, 40]);
      assert.equal(line(), 'Set back as it was.');
    } else {
      assert.deepEqual(writes, overlaps ? ['SetVolume 25', 'SetVolume 15'] : ['SetVolume 25'], line());
      assert.deepEqual([kitchen.lead, hall.play, kitchen.volume], [hall.ref, 'PLAYING', overlaps ? 15 : 25]);
      const [undo] = d.rows('SELECT result FROM house_log WHERE card_id = ? ORDER BY id DESC', cardId);
      assert.equal(undo?.['result'], 'no_answer', line());
      assert.match(line(), /did not answer/);
      assert.doesNotMatch(line(), /Set back/);
    }
  });
}

test('daemon.house_speakers: a muted follower cannot confirm an audible volume', async (t) => {
  const { d, home } = await withHouse(t, [], nearHere());
  const sonos = new FakeHousehold();
  t.after(sonos.close);
  const kitchen = sonos.speaker('Kitchen', { muted: true, volume: 17 });
  const hall = sonos.speaker('Hall');
  sonos.joins(kitchen, hall);
  for (const speaker of [kitchen, hall]) home.others.add(await sonos.on(speaker));
  await d.host.port('house').find();
  await until(
    'both speakers are heard',
    () => now(d).candidates.filter((c) => c.driver === 'sonos').length === 2,
  );
  const excluded = encodeURIComponent(`sonos:${hall.ref}`);
  await d.phone.change('PATCH', `/house/candidates/${excluded}`, { notMine: true });
  await d.phone.change('POST', '/house/pair', { candidate: `sonos:${kitchen.ref}`, proof: {} });
  await until('only the follower is in Rooms', () => now(d).parts.length === 1);
  const [part] = now(d).parts;
  assert.ok(part);
  const tap = async (volume: number) => {
    const request = { part: part.id, ability: 'media', value: { volume }, tTap: d.host.clock.now() };
    return (await act<HouseActAnswer>(d, request)).outcomes[0];
  };
  const answer = sonos.answer.bind(sonos);
  sonos.answer = (ref, action, body) => {
    kitchen.lies = action === 'SetMute';
    return answer(ref, action, body);
  };
  assert.equal((await tap(0))?.result, 'confirmed');
  assert.equal(kitchen.asked.includes('SetMute 0'), false);
  const result = await tap(12);
  assert.deepEqual([kitchen.volume, kitchen.muted], [12, true]);
  assert.equal(kitchen.asked.filter((a) => a === 'SetMute 0').length, 1);
  assert.equal(result?.result, 'failed');
  assert.match(result.words ?? '', /mute/);
  const sound = now(d).parts[0]?.state.find((s) => s.ability === 'media');
  assert.deepEqual(sound?.value, { volume: 12, muted: true });
  await d.phone.change('POST', '/house/read', { part: part.id });
  assert.equal(now(d).parts[0]?.reach, 'ok');
  assert.deepEqual(hall.asked, []);
});
