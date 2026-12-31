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
import { Scheduler } from '../../../src/scheduler/scheduler.ts';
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
    return again;
  };
  return { d, speakers, lead, member, id, tap, make, run, log, skips, memberLost, lost, restart, gate, hall };
}

test('daemon.rule_next: a skip whose answer is lost is asked for once, and the owner hears of it', async (t) => {
  const { d, make, run, log, skips, lost, lead } = await rooms(t);
  const slug = await make('Arrival music', 'i_arrive');
  for (const action of ['Next', 'GetPositionInfo']) lost.add(action);
  await run(slug);
  await until(
    'both rooms have ended',
    () => log().every((r) => r['result'] === 'no_answer') && log().length === 2,
  );
  await until('the rule is over', () => d.rows("SELECT 1 FROM occurrences WHERE state = 'due'").length === 0);
  assert.deepEqual([skips(), lead.at, log().length], [1, 1, 2]);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY id DESC LIMIT 1");
  assert.match(String(card?.['body']), /did not answer/);
});

test('daemon.rule_next: a speaker that could not be reached at all is asked again, and the title goes one further', async (t) => {
  const { d, make, run, skips, gate, lead } = await rooms(t, 'apart');
  const slug = await make('Arrival music', 'i_arrive', [lead]);
  const silent = () => Promise.reject(new XinuError('house_no_answer', 'The room did not answer.'));
  gate.reply = (ref) => (ref === lead.ref ? silent() : undefined);
  await run(slug);
  const ends = () => d.rows("SELECT result FROM house_log WHERE cause LIKE 'rule:%'").map((r) => r['result']);
  await until('it was not reached', () => ends()[0] === 'no_answer');
  assert.equal(skips(), 0);
  delete gate.reply;
  await until('the next try is done', () => ends()[1] === 'confirmed', 40_000);
  assert.deepEqual([skips(), lead.at], [1, 1]);
});

test('daemon.rule_next: a room that was silent while the other one of its group skipped does not skip once more', async (t) => {
  const { d, make, run, skips, gate, lead, member } = await rooms(t);
  const slug = await make('Arrival music', 'i_arrive');
  const silent = () => Promise.reject(new XinuError('house_no_answer', 'The room did not answer.'));
  gate.reply = (ref) => (ref === member.ref ? silent() : undefined);
  await run(slug);
  await until('the title has changed', () => skips() === 1);
  delete gate.reply;
  await until('the rule is over', () => d.rows("SELECT 1 FROM occurrences WHERE state = 'due'").length === 0);
  assert.deepEqual([skips(), lead.at], [1, 1]);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY id DESC LIMIT 1");
  assert.match(String(card?.['body']), /“Bath speaker” did not answer/);
});

test('daemon.rule_next: a rule starts beside a silent room of the group, and its card names that room', async (t) => {
  const { d, make, run, skips, memberLost, lead } = await rooms(t);
  const slug = await make('Arrival music', 'i_arrive', [lead]);
  lead.play = 'PAUSED_PLAYBACK';
  memberLost.add('GetVolume');
  await run(slug);
  await until('it has begun', () => skips() === 1);
  await until('the rule is over', () => d.rows("SELECT 1 FROM occurrences WHERE state = 'due'").length === 0);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY id DESC LIMIT 1");
  assert.match(String(card?.['body']), /Arrival music.* ran\. .*I couldn't check how loud Bath speaker is\./);
});

test('daemon.rule_next: a restart in the middle of a skip does not skip again, and the owner hears that its answer never came', async (t) => {
  const { d, make, run, log, skips, gate, lost, lead, restart } = await rooms(t);
  const slug = await make('Arrival music', 'i_arrive');
  // Which title plays now would say that it was done.
  lost.add('GetPositionInfo');
  const held = Promise.withResolvers<void>();
  gate.reply = (_, action) => (action === 'Next' ? held.promise : undefined);
  await run(slug);
  await until('the skip has gone out', () => skips() === 1);
  const cause = String(log()[0]?.['cause']);
  // The answer is lost once the rule has been cut off, so only the start after this one can tell of it.
  const { mock } = t.mock.method(Scheduler.prototype, 'close');
  const restarting = restart(cause);
  await until('the scheduler has aborted its work', () => mock.callCount() > 0);
  delete gate.reply;
  held.reject(new XinuError('house_no_answer', 'The answer was lost.'));
  const again = await restarting;
  assert.deepEqual([skips(), lead.at], [1, 1], String(d.lines.at(-1)));
  assert.deepEqual(
    log(again).map((row) => row['result']),
    ['no_answer', 'no_answer'],
  );
  const [card] = again.rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY id DESC LIMIT 1");
  assert.match(String(card?.['body']), /Arrival music.*did not answer/);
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
