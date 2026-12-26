import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { every } from '../support/automations.ts';
import { DAY, HOUR } from '../support/scheduler-lab.ts';
import { Feed, byMail, bySlack, triggersLab, watches } from '../support/triggers-lab.ts';

const SECOND = 1000;

test('group.window: the first starts at once, what follows within a minute is one follow-up, and then it begins anew', async (t) => {
  const [mail, slack] = [new Feed(), new Feed()];
  const lab = await triggersLab(t, { 'message:mail': mail, 'message:slack': slack });
  const began = lab.b.clock.now();
  const at: number[] = [];
  lab.scripts.answer = () => {
    at.push((lab.b.clock.now() - began) / SECOND);
    return { result: 'nothing' };
  };
  await lab.make(watches('either', { kind: 'group', any: [byMail, bySlack] }));
  mail.add('same');
  await lab.tell('message:mail');
  assert.deepEqual(at, [0]);
  await lab.pass(10 * SECOND);
  // The same key of another member is another thing.
  slack.add('same');
  await lab.tell('message:slack');
  await lab.pass(49 * SECOND);
  mail.add('third');
  await lab.tell('message:mail');
  assert.deepEqual(at, [0]);
  await lab.pass(2 * SECOND, SECOND);
  slack.add('fourth');
  await lab.tell('message:slack');
  assert.deepEqual(at, [0, 60, 61]);
  assert.deepEqual(
    lab.groups('either').map((g) => g.map((o) => o.key)),
    [['m0:same'], ['m1:same', 'm0:third'], ['m1:fourth']],
  );
  assert.deepEqual(
    lab.scripts.seen.map((j) => j.input.events.map((e) => e['key'])),
    [['same'], ['same', 'third'], ['fourth']],
  );
});

test('group.window: the follow-up waits for the end of the run as well', async (t) => {
  const mail = new Feed();
  const lab = await triggersLab(t, { 'message:mail': mail, 'message:slack': new Feed() });
  const gate = Promise.withResolvers<undefined>();
  let runs = 0;
  lab.scripts.answer = async () => {
    if (++runs === 1) await gate.promise;
    return { result: 'nothing' };
  };
  await lab.make(watches('either', { kind: 'group', any: [byMail, bySlack] }));
  for (const [key, then] of [
    ['a', 10],
    ['b', 80],
    ['c', 1],
  ] as const) {
    mail.add(key);
    await lab.tell('message:mail');
    await lab.pass(then * SECOND);
  }
  assert.equal(runs, 1);
  gate.resolve(undefined);
  await lab.pass(SECOND);
  assert.equal(runs, 2);
  assert.deepEqual(
    lab.groups('either').map((g) => g.map((o) => o.key)),
    [['m0:a'], ['m0:b', 'm0:c']],
  );
});

test('group.time: a time in a group fires on the clock of the owner, once a day, and a day away is one run', async (t) => {
  const mail = new Feed();
  const lab = await triggersLab(t, { 'message:mail': mail });
  const trigger: Trigger = { kind: 'group', any: [every('0 10 * * *'), byMail] };
  await lab.make(watches('either', trigger));
  await lab.pass(HOUR);
  assert.deepEqual(
    lab.all('either').map((o) => [o.key, o.state]),
    [['m0:l:2027-01-18T10:00', 'nothing_to_do']],
  );
  mail.add('one');
  await lab.tell('message:mail');
  assert.equal(lab.states('either').length, 2);
  // It waits for the end of the minute that the time has opened.
  await lab.pass(60 * SECOND);
  await lab.b.clock.jump(3 * DAY);
  await lab.pass(5 * 60 * SECOND, 60 * SECOND);
  const times = lab.all('either').filter((o) => o.key.startsWith('m0:'));
  assert.deepEqual(times.map((o) => o.key.slice(5)).sort(), [
    ...['2027-01-18T10:00', '2027-01-19T10:00', '2027-01-20T10:00', '2027-01-21T10:00'],
  ]);
  assert.equal(
    times.filter((o) => o.state === 'nothing_to_do').length,
    2,
    'the newest stands for the others',
  );
  assert.throws(
    () => lab.propose(watches('late', { kind: 'group', any: [{ kind: 'once', at: 1 }, byMail] })),
    /over, or never comes/,
  );
});
