import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, ProposalCard } from '@xinu/proto';
import { FakeHousehold, type FakeSpeaker, simulatedHouse } from '../../../../fakes/house/index.ts';
import { XinuError } from '../../../src/errors.ts';
import type { NearQuestion } from '../../../src/house/accounts.ts';
import { houseModule } from '../../../src/house/module.ts';
import { ByNear } from '../../../src/house/near-way.ts';
import { PLACE } from '../../../src/house/simulated-host.ts';
import { dataDir } from '../../../src/store/datadir.ts';
import { finds, says } from '../../kept/talk.ts';
import { until } from '../../support/model-lab.ts';
import { type Turn, nothingToKeep } from '../../support/scripted-provider/script.ts';
import { tempRoot } from '../../support/temp-store.ts';
import { wholeDaemon } from '../../support/whole-daemon.ts';
import { nearHere } from '../support/near-here.ts';
import { act, now } from '../support/with-daemon.ts';

async function rooms(t: TestContext, setup: 'together' | 'apart' | 'with Hall' = 'together') {
  const turns: Turn[] = [];
  // The same house stays up while the daemon stops and reopens its store.
  const root = tempRoot(t);
  const home = await simulatedHouse();
  t.after(() => home.close());
  mkdirSync(join(root, 'house'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'house', PLACE), JSON.stringify({ hub: home.hub.port }));
  const start = (isNew: boolean) =>
    wholeDaemon(t, (seen) => nothingToKeep(seen) ?? turns.shift() ?? says('Done.'), {
      root,
      isNew,
      swap: (m) => (m.name === 'house' ? houseModule({ dir: dataDir(root), near: nearHere() }) : m),
    });
  const d = await start(true);
  await d.host.need('house');
  await until('the server is at home', () => now(d).place === 'here');
  const speakers = new FakeHousehold();
  t.after(speakers.close);
  // Different tracks with the same title. A refresh cannot tell the rule whether Next happened.
  const tracks = Array.from({ length: 6 }, () => ({ title: 'Interlude' }));
  const lead = speakers.speaker('Kitchen', { play: 'PLAYING', tracks });
  const hall = setup === 'with Hall' ? speakers.speaker('Hall') : undefined;
  const member = speakers.speaker('Bath');
  if (setup !== 'apart') speakers.joins(member, lead);
  const memberLost = new Set<string>();
  const lost = new Set<string>();
  const gate: { reply?: (ref: string, action: string) => Promise<void> | undefined } = {};
  t.mock.method(ByNear.prototype, 'ask', (thing: string, { soap }: NearQuestion) => {
    const ref = thing.slice('sonos:'.length);
    const action = /#(\w+)"$/.exec(soap?.action ?? '')?.[1] ?? '';
    const answer = speakers.answer(ref, action, soap?.body ?? '');
    if (ref === member.ref && memberLost.has(action))
      return Promise.reject(new XinuError('house_no_answer', 'The room did not answer.'));
    if (ref === lead.ref && lost.has(action) && (action !== 'GetPositionInfo' || lead.at > 0))
      return Promise.reject(new XinuError('house_no_answer', 'The answer was lost.'));
    return gate.reply?.(ref, action)?.then(() => answer) ?? Promise.resolve(answer);
  });
  for (const s of speakers.speakers) home.others.add(await speakers.on(s));
  await d.host.port('house').find();
  const candidate = `sonos:${lead.ref}`;
  await until('the kitchen is heard', () => now(d).candidates.some((c) => c.key === candidate));
  await d.phone.change('POST', '/house/pair', { candidate, proof: {} });
  await until('all speakers are paired', () => now(d).parts.length === speakers.speakers.length);
  const id = (s: FakeSpeaker) =>
    now(d).parts.find((p) => p.name.startsWith(s.name))?.id ?? assert.fail(s.name);
  const tap = (s: FakeSpeaker, value: 'next' | { volume: number }) =>
    act<HouseActAnswer>(d, { part: id(s), ability: 'media', value, tTap: d.host.clock.now() });
  // The owner tries the connection before a rule can use it.
  assert.equal((await tap(lead, { volume: 20 })).outcomes[0]?.result, 'confirmed');
  await d.host.need('houseRules');
  const make = async (name: string, presence: string, targets = [lead, member]) => {
    const rule = {
      when: { presence },
      do: targets.map((s) => ({ part: id(s), ability: 'media', value: 'next' })),
    };
    turns.push(finds('house', 'rule', { name, rule }), says('Ready.'));
    assert.equal(await d.ask(await d.thread(), `Make the rule ${name}.`), 'succeeded');
    const [row] = d.rows("SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open'");
    const card = JSON.parse(String(row?.['body'])) as ProposalCard;
    assert.ok(card.rule);
    await d.phone.change('POST', `/proposals/${card.proposalId}/resolve`, { decision: 'accept' });
    return card.rule.slug;
  };
  const run = async (slug: string) => {
    const answer = await d.phone.change('POST', `/automations/primary/${slug}/run`, {});
    assert.equal(answer['fired'], 'created');
  };
  const log = (daemon = d) =>
    daemon.rows(
      "SELECT part_id, cause, result FROM house_log WHERE cause LIKE 'rule:%' AND t_out IS NOT NULL ORDER BY id",
    );
  const skips = () => lead.asked.filter((a) => a === 'Next').length;
  const restart = async (cause: string) => {
    await d.stop();
    memberLost.clear();
    lost.clear();
    const again = await start(false);
    await again.host.need('houseRules');
    // The mocked speakers can answer before the simulated house process has finished starting.
    await again.host.port('house').keeper.settle();
    // At startup the scheduler can be ahead of the house. Let its retries finish before counting writes.
    await until(
      'the restarted occurrence finishes',
      () =>
        again.rows("SELECT 1 FROM occurrences WHERE 'rule:' || id = ? AND state <> 'due'", cause).length > 0,
      40_000,
    );
    return log(again);
  };
  return { d, speakers, lead, member, id, tap, make, run, log, skips, memberLost, lost, restart, gate, hall };
}

for (const playing of [true, false]) {
  const state = playing ? 'playing' : 'paused';
  test(`daemon.rule_next: concurrent leaders share one skip after a delayed ${state} reply`, async (t) => {
    const { speakers, lead, member, make, run, log, gate } = await rooms(t, 'apart');
    const slug = await make('Arrival music', 'i_arrive');
    member.play = playing ? 'PLAYING' : 'PAUSED_PLAYBACK';
    const kitchen = Promise.withResolvers<void>();
    const bath = Promise.withResolvers<void>();
    // Both have found separate queues. Bath joins before Kitchen checks whom it will advance.
    gate.reply = (ref, action) => {
      if (action !== 'GetTransportInfo') return;
      if (ref === lead.ref) return kitchen.promise;
      speakers.joins(member, lead);
      kitchen.resolve();
      return bath.promise;
    };
    try {
      await run(slug);
      await until('Kitchen confirms its skip', () => log().some((r) => r['result'] === 'confirmed'));
      speakers.parts(lead);
      assert.equal(member.at, 1);
      member.volume = 90;
    } finally {
      delete gate.reply;
      kitchen.resolve();
      bath.resolve();
    }
    await until('both rooms answer', () => log().length === 2 && log().every((r) => r['result'] !== 'sent'));
    assert.deepEqual(
      member.asked.filter((a) => a === 'Next' || a.startsWith('SetVolume')),
      [],
      'Bath must not write after inheriting the advanced queue',
    );
    assert.equal(member.at, 1);
    assert.deepEqual(
      log().map((r) => r['result']),
      ['confirmed', 'confirmed'],
    );
  });
}

test('daemon.rule_next: a second handoff preserves an unanswered skip across restart', async (t) => {
  const h = await rooms(t, 'with Hall');
  const { d, speakers, lead, member, hall, make, run, log, lost, id, gate, restart } = h;
  assert.ok(hall);
  const slug = await make('Arrival music', 'i_arrive', [lead, hall]);
  lost.add('Next');
  lost.add('GetPositionInfo');
  gate.reply = (ref, action) => {
    if (ref === hall.ref && action === 'GetTransportInfo')
      return Promise.reject(new XinuError('house_no_answer', 'Hall did not answer.'));
  };
  await run(slug);
  await until('both rooms time out', () => log().filter((r) => r['result'] === 'no_answer').length === 2);
  delete gate.reply;
  lost.clear();
  const cause = String(log()[0]?.['cause']);
  const target = id(hall);
  speakers.joins(hall, lead);
  speakers.parts(lead);
  assert.equal(member.lead, hall.ref);
  assert.equal(hall.at, 1);
  await d.waited(10_001);
  await until('both retry', () => log().length === 4 && log().every((r) => r['result'] !== 'sent'));
  assert.equal(log().findLast((r) => r['part_id'] === target)?.['result'], 'no_answer');
  // Bath was the only link to the first group. Hall keeps the queue when Bath leaves.
  speakers.parts(member);
  const rows = await restart(cause);
  assert.deepEqual(
    hall.asked.filter((a) => a === 'Next'),
    [],
    'Hall must not skip the same queue twice',
  );
  assert.equal(hall.at, 1);
  assert.equal(rows.slice(4).findLast((r) => r['part_id'] === target)?.['result'], 'no_answer');
});

test('daemon.rule_next: a late follower cannot confirm a skip on Hall’s queue', async (t) => {
  const { speakers, lead, member, hall, make, run, log, id, gate } = await rooms(t, 'with Hall');
  assert.ok(hall);
  const slug = await make('Arrival music', 'i_arrive', [lead, hall]);
  hall.play = 'PLAYING';
  const transport = Promise.withResolvers<void>();
  let waiting = false;
  gate.reply = (ref, action) => {
    if (ref !== hall.ref || action !== 'GetTransportInfo') return;
    waiting = true;
    return transport.promise;
  };
  try {
    await run(slug);
    await until('Kitchen confirms while Hall waits', () => waiting && log()[0]?.['result'] === 'confirmed');
    speakers.joins(member, hall);
  } finally {
    delete gate.reply;
    transport.resolve();
  }
  await until('Hall answers', () => log().length === 2 && log()[1]?.['result'] !== 'sent');
  assert.deepEqual([lead.at, hall.at], [1, 0]);
  assert.equal(log()[1]?.['part_id'], id(hall));
  assert.equal(log()[1]?.['result'], 'no_answer', 'Bath heard Kitchen advance, not Hall');
});

test('daemon.rule_next: a late arrival cannot borrow a cached confirmation', async (t) => {
  const { d, speakers, lead, hall, make, run, log, gate, id } = await rooms(t, 'with Hall');
  assert.ok(hall);
  const slug = await make('Arrival music', 'i_arrive', [lead, hall]);
  gate.reply = (ref, action) => {
    if (ref === hall.ref && action === 'GetMediaInfo')
      return Promise.reject(new XinuError('house_no_answer', 'Hall did not answer.'));
  };
  await run(slug);
  await until('both rooms answer', () => log().length === 2 && log().every((r) => r['result'] !== 'sent'));
  assert.deepEqual(
    log().map((r) => r['result']),
    ['confirmed', 'no_answer'],
  );
  delete gate.reply;
  speakers.joins(hall, lead);
  await d.waited(10_001);
  await until('Hall retries', () => log().length === 3 && log()[2]?.['result'] !== 'sent');
  assert.equal(log()[2]?.['part_id'], id(hall));
  assert.equal(log()[2]?.['result'], 'no_answer', 'Hall arrived after Kitchen advanced');
  assert.equal(lead.at, 1);
});

test('daemon.rule_next: a follower URI cannot confirm a lost Next reply', async (t) => {
  const { speakers, lead, hall, make, run, log, skips, gate } = await rooms(t, 'with Hall');
  assert.ok(hall);
  const slug = await make('Arrival music', 'i_arrive', [lead]);
  lead.lies = true;
  gate.reply = (ref, action) => {
    if (ref !== lead.ref || action !== 'Next') return;
    speakers.joins(lead, hall);
    return Promise.reject(new XinuError('house_no_answer', 'The answer was lost.'));
  };
  await run(slug);
  await until('Kitchen answers', () => log().length === 1 && log()[0]?.['result'] !== 'sent');
  assert.equal(skips(), 1);
  assert.deepEqual([lead.at, hall.at], [0, 0]);
  assert.equal(log()[0]?.['result'], 'no_answer', 'changing leaders did not advance a track');
});

test('daemon.rule_next: a new leader cannot confirm a lost reply from another group', async (t) => {
  const { d, speakers, lead, member, hall, make, run, log, lost, id } = await rooms(t, 'with Hall');
  assert.ok(hall);
  const slug = await make('Arrival music', 'i_arrive', [member, hall]);
  lost.add('Next');
  lost.add('GetPositionInfo');
  await run(slug);
  await until('both groups answer', () => log().length === 2 && log().every((r) => r['result'] !== 'sent'));
  assert.deepEqual(
    log().map((r) => [r['part_id'], r['result']]),
    [
      [id(member), 'no_answer'],
      [id(hall), 'confirmed'],
    ],
  );
  lost.clear();
  speakers.joins(hall, lead);
  speakers.parts(lead);
  assert.equal(member.lead, hall.ref);
  await d.waited(10_001);
  await until('Bath retries under Hall', () => log().length > 2 && log()[2]?.['result'] !== 'sent');
  assert.equal(log()[2]?.['part_id'], id(member));
  assert.equal(log()[2]?.['result'], 'no_answer', 'Bath still has no answer for its original queue');
  assert.deepEqual(
    [lead, member, hall].map((s) => s.asked.filter((a) => a === 'Next').length),
    [1, 0, 1],
  );
});

for (const uncertain of [false, true]) {
  const answer = uncertain ? 'unanswered' : 'confirmed';
  test(`daemon.rule_next: restart after Next is ${answer} keeps one skip for the occurrence`, async (t) => {
    const { lead, member, id, make, run, log, skips, memberLost, lost, restart } = await rooms(t);
    const slug = await make('Arrival music', 'i_arrive');
    const follower = id(member);
    memberLost.add('GetMediaInfo');
    if (uncertain) {
      lost.add('Next');
      lost.add('GetPositionInfo');
    }
    await run(slug);
    await until('both rooms answer', () => log().length === 2 && log().every((r) => r['result'] !== 'sent'));
    assert.deepEqual(
      log().map((r) => r['result']),
      [uncertain ? 'no_answer' : 'confirmed', 'no_answer'],
    );
    assert.equal(skips(), 1);
    const cause = String(log()[0]?.['cause']);
    const retry = (await restart(cause)).slice(2).findLast((r) => r['part_id'] === follower);
    assert.equal(retry?.['cause'], cause);
    assert.equal(skips(), 1, 'one physical Next across daemon restart');
    assert.equal(lead.at, 1);
    assert.equal(retry?.['result'], uncertain ? 'no_answer' : 'confirmed');
  });
}

for (const resume of ['retry', 'restart']) {
  for (const uncertain of [false, true]) {
    const answer = uncertain ? 'no_answer' : 'confirmed';
    for (const setup of ['together', 'with Hall'] as const) {
      const change = setup === 'with Hall' ? 'new leader' : 'leader handoff';
      test(`daemon.rule_next: ${change} on ${resume} keeps one ${answer} skip`, async (t) => {
        const h = await rooms(t, setup);
        const { d, speakers, lead, member, hall, id, make, run, log, memberLost, lost, restart } = h;
        const slug = await make('Arrival music', 'i_arrive', uncertain ? [member] : [lead, member]);
        const bath = id(member);
        if (uncertain) {
          lost.add('Next');
          lost.add('GetPositionInfo');
        } else memberLost.add('GetMediaInfo');
        await run(slug);
        const count = uncertain ? 1 : 2;
        await until(
          'the first attempt finishes',
          () => log().length === count && log().every((r) => r['result'] !== 'sent'),
        );
        assert.deepEqual(
          log().map((r) => r['result']),
          uncertain ? ['no_answer'] : ['confirmed', 'no_answer'],
        );
        const cause = String(log()[0]?.['cause']);
        // Hall joins only after Next. When Kitchen leaves, Bath follows whoever inherits the queue.
        const heir = hall ?? member;
        if (hall !== undefined) speakers.joins(hall, lead);
        speakers.parts(lead);
        if (hall === undefined) speakers.joins(lead, member);
        assert.equal(member.lead, heir.ref);
        assert.equal(heir.at, 1);
        lost.clear();
        memberLost.clear();
        if (resume === 'retry') {
          await d.waited(10_001);
          await until('Bath answers', () => log().length > count && log()[count]?.['result'] !== 'sent');
        }
        const rows = resume === 'retry' ? log() : await restart(cause);
        const retry = rows.slice(count).findLast((r) => r['part_id'] === bath);
        assert.equal(retry?.['cause'], cause);
        assert.deepEqual(
          speakers.speakers.map((s) => s.asked.filter((a) => a === 'Next').length),
          hall === undefined ? [1, 0] : [1, 0, 0],
          'only Kitchen advanced the queue',
        );
        assert.equal(heir.at, 1);
        assert.equal(retry?.['result'], answer);
      });
    }
  }

  for (const change of ['leader', 'membership', 'source']) {
    test(`daemon.rule_next: stale ${change} on ${resume} cannot confirm a former group's skip`, async (t) => {
      const { d, speakers, lead, member, id, make, run, log, memberLost, restart } = await rooms(t);
      const slug = await make('Arrival music', 'i_arrive');
      const follower = id(member);
      memberLost.add('GetMediaInfo');
      await run(slug);
      await until(
        'the first skip finishes',
        () => log().length === 2 && log().every((r) => r['result'] !== 'sent'),
      );
      assert.deepEqual(
        log().map((r) => r['result']),
        ['confirmed', 'no_answer'],
      );
      const cause = String(log()[0]?.['cause']);
      // Only one report has changed. Even a room that appears to lead must agree with the group.
      const hall = speakers.speaker('Hall');
      if (change === 'leader') lead.uri = `x-rincon:${hall.ref}`;
      else if (change === 'source') member.uri = `x-rincon-queue:${member.ref}#0`;
      else member.lead = hall.ref;
      memberLost.clear();
      if (resume === 'retry') {
        await d.waited(10_001);
        await until('the follower answers', () => log().length > 2 && log()[2]?.['result'] !== 'sent');
      }
      const rows = resume === 'retry' ? log() : await restart(cause);
      const retry = rows.slice(2).findLast((r) => r['part_id'] === follower);
      assert.equal(retry?.['cause'], cause);
      assert.deepEqual(
        [lead, member, hall].map((s) => s.asked.filter((a) => a === 'Next').length),
        [1, 0, 0],
      );
      assert.equal(retry?.['result'], 'refused');
    });
  }
}

test('daemon.rule_next: paused Next retries a follower volume timeout before any write', async (t) => {
  const { d, lead, member, make, run, log, memberLost, skips } = await rooms(t);
  lead.play = 'PAUSED_PLAYBACK';
  const slug = await make('Arrival music', 'i_arrive', [lead]);
  memberLost.add('GetVolume');
  await run(slug);
  await until('the volume check ends', () => log().length === 1 && log()[0]?.['result'] !== 'sent');
  assert.equal(log()[0]?.['result'], 'no_answer');
  assert.equal(skips(), 0);
  memberLost.clear();
  await d.waited(10_001);
  await until('the retry ends', () => log().length === 2 && log()[1]?.['result'] !== 'sent');
  assert.equal(log()[1]?.['cause'], log()[0]?.['cause']);
  assert.equal(log()[1]?.['result'], 'confirmed');
  assert.equal(skips(), 1);
  assert.equal(
    member.asked.some((a) => a.startsWith('SetVolume')),
    false,
  );
});

test('daemon.rule_next: a follower volume timeout after a reduction keeps the partial effect', async (t) => {
  const { d, lead, make, run, log, memberLost, skips } = await rooms(t);
  lead.play = 'PAUSED_PLAYBACK';
  const slug = await make('Arrival music', 'i_arrive', [lead]);
  lead.volume = 90;
  memberLost.add('GetVolume');
  await run(slug);
  await until('the reduction ends', () => log().length === 1 && log()[0]?.['result'] !== 'sent');
  memberLost.clear();
  await d.waited(10_001);
  assert.deepEqual(
    log().map((r) => r['result']),
    ['failed'],
  );
  assert.ok(lead.volume < 90);
  assert.equal(skips(), 0);
});

test('daemon.rule_next: two different groups advance independently in one occurrence', async (t) => {
  const { lead, member, make, run, log } = await rooms(t, 'apart');
  await run(await make('Arrival music', 'i_arrive'));
  await until('both groups answer', () => log().filter((r) => r['result'] === 'confirmed').length === 2);
  assert.deepEqual([lead.at, member.at], [1, 1]);
});

test('daemon.rule_next: a transient transport read can recover before the first write', async (t) => {
  const { d, make, run, log, skips, lost } = await rooms(t);
  const slug = await make('Arrival music', 'i_arrive');
  lost.add('GetTransportInfo');
  await run(slug);
  await until('both reads fail', () => log().filter((r) => r['result'] === 'no_answer').length === 2);
  assert.equal(skips(), 0);
  lost.clear();
  await d.waited(10_001);
  await until('both retries end', () => log().length === 4 && log().every((r) => r['result'] !== 'sent'));
  assert.equal(skips(), 1, 'retry the read and send one Next');
  assert.deepEqual(
    log()
      .slice(2)
      .map((r) => r['result']),
    ['confirmed', 'confirmed'],
  );
});

test('daemon.rule_next: a room that finds its leader on retry shares the first skip', async (t) => {
  const { d, lead, member, id, make, run, log, skips, memberLost } = await rooms(t);
  const slug = await make('Arrival music', 'i_arrive');
  memberLost.add('GetMediaInfo');
  await run(slug);
  await until('both first answers', () => log().length === 2 && log().every((r) => r['result'] !== 'sent'));
  assert.deepEqual(
    log().map((r) => [r['part_id'], r['result']]),
    [
      [id(lead), 'confirmed'],
      [id(member), 'no_answer'],
    ],
  );
  assert.equal(skips(), 1);
  memberLost.clear();
  await d.waited(10_001);
  await until('the member answers on retry', () => log()[2]?.['result'] === 'confirmed');
  assert.equal(log()[2]?.['part_id'], id(member));
  assert.equal(log()[2]?.['cause'], log()[0]?.['cause']);
  assert.equal(skips(), 1, 'one physical Next after member recovery');
  assert.equal(lead.at, 1);
});

test('daemon.rule_next: a later occurrence, a different rule and separate taps each advance again', async (t) => {
  const { lead, member, tap, make, run, log, skips } = await rooms(t);
  const arrival = await make('Arrival music', 'i_arrive');
  const leaving = await make('Leaving music', 'i_leave');
  assert.notEqual(arrival, leaving);
  for (const [i, slug] of [arrival, arrival, leaving].entries()) {
    await run(slug);
    await until(
      'both rooms confirm',
      () => log().filter((r) => r['result'] === 'confirmed').length === 2 * (i + 1),
    );
    assert.equal(skips(), i + 1);
  }
  assert.equal(new Set(log().map((r) => r['cause'])).size, 3);
  for (const room of [lead, member]) assert.equal((await tap(room, 'next')).outcomes[0]?.result, 'confirmed');
  assert.equal(skips(), 5);
  assert.equal(lead.at, 5);
});
