import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { WHY, automation, every } from '../support/automations.ts';
import { cardRecord } from '../../src/store/index.ts';
import { noticeActs } from '../../src/gateway/ports.ts';
import { registerGate, registerTrigger } from '../../src/scheduler/registries.ts';
import { forRunOf } from '../../src/scheduler/runs.ts';
import { registerSpaceGate, spaceOpened } from '../../src/engine/registry.ts';
import { rest } from '../support/engine-start.ts';
import {
  DAY,
  HOUR,
  MINUTE,
  NINE,
  type SchedulerLab,
  id,
  schedulerLab,
  tells,
} from '../support/scheduler-lab.ts';
import { type Script, untilStopped } from '../support/scripted-worker.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const report = (text: string) => ({ result: 'report', text });

test('occurrence.once: a script runs at its time, once, and its report is one card', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => report('Three are left.');
  const made = await lab.make(automation());
  assert.equal(made.free, true, 'code alone that tells only the owner');
  assert.deepEqual(lab.all(), [], 'nothing is due');
  await lab.pass(DAY - MINUTE);
  assert.equal(lab.scripts.seen.length, 0);
  await lab.pass(MINUTE);
  assert.deepEqual(lab.states(), ['done']);
  assert.deepEqual(lab.told('text'), ['Three are left.']);
  assert.equal(lab.runs().length, 0, 'no model');
  await lab.pass(HOUR, MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
});

test('occurrence.closed_space: what is due in a closed space waits, code and reminders too, and comes when it opens', async (t) => {
  let isClosed = true;
  const lab = await schedulerLab(t, {
    wire: () => registerSpaceGate('test', (space) => isClosed && space === 'personal'),
  });
  lab.scripts.answer = () => report('Three are left.');
  await lab.make(automation());
  await lab.make(automation({ slug: 'desk', delivery: { space: 'work', notify: 'push' } }));
  const pills = { text: 'Take the pills', when: { at: '30m' }, space: 'personal' };
  lab.b.tx((x) =>
    lab.b.port('reminders').make(x, pills, { bot: 'primary', by: 'owner', labels: NO_LABELS, given: [] }),
  );
  await lab.pass(DAY, HOUR);
  assert.deepEqual([lab.states('desk'), lab.states('shop')], [['done'], ['due']], 'the other space goes on');
  assert.deepEqual([lab.scripts.seen.length, lab.b.cards('reminder').length], [1, 0]);

  isClosed = false;
  spaceOpened();
  await rest();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([lab.states('shop'), lab.b.cards('reminder').length], [['done'], 1]);
  assert.equal(lab.scripts.seen.length, 2);
});

test('occurrence.idle: while nothing is planned no timer waits, and with a plan there is one', async (t) => {
  const lab = await schedulerLab(t);
  const before = lab.b.clock.waiting;

  await lab.make(automation());
  assert.equal(lab.b.clock.waiting, before + 1);
  await lab.pass(3 * HOUR, HOUR);
  assert.equal(lab.scripts.seen.length, 0);
  lab.b.tx((x) => lab.versions.disable(x, id()));
  await rest();
  assert.equal(lab.b.clock.waiting, before);
});

test('gate.false_costs_nothing', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: false, state: { seen: 1 } });
  const gate = { language: 'sh', source: 'true' } as const;
  await lab.make(automation({ prompt: 'Say what is new.', gate, trigger: every('0 * * * *') }));
  await lab.pass(3 * HOUR, HOUR);
  assert.deepEqual(lab.states(), ['gated_out', 'gated_out', 'gated_out']);
  assert.deepEqual(lab.runs(), []);
  assert.equal(lab.b.read((r) => r.prepare('SELECT count(*) AS n FROM usage').get([]))?.['n'], 0);
  assert.deepEqual(lab.scripts.seen.at(-1)?.input.state, { seen: 1 }, 'what it saved comes back');
  assert.deepEqual([lab.notices(), lab.told('text')], [[], []]);
});

test('gate.wakes: one run for the firing, with what the gate found as outside text', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: true, context: 'It is back.', state: 'new' });
  const gate = { language: 'sh', source: 'true' } as const;
  await lab.make(automation({ prompt: 'Say what is new.', gate, trigger: every('0 * * * *') }));
  lab.b.worker.next.push(tells());
  await lab.pass(HOUR);
  assert.deepEqual(lab.states(), ['done']);
  const [run] = lab.runs();
  assert.deepEqual([run?.state, run?.occurrence], ['succeeded', lab.all()[0]?.id]);
  const said = lab.b.read((r) =>
    r.prepare('SELECT origin, blocks FROM messages WHERE run_id = ? ORDER BY id').all([run?.id ?? '']),
  );
  assert.deepEqual(
    said.map((m) => m['origin']),
    ['system', 'untrusted'],
  );
  assert.match(String(said[1]?.['blocks']), /It is back\./);
  lab.scripts.answer = () => ({ wake: false });
  await lab.pass(HOUR);
  assert.equal(lab.scripts.seen.at(-1)?.input.state, 'new', 'saved once the run had ended well');
});

test('gate.told: what a check of ours has found is saved with the card that tells it, and a run that tells nothing saves nothing', async (t) => {
  const seen: unknown[] = [];
  const asked: string[] = [];
  let isTold = false;
  let found = 'one';
  // More than a script may keep: a check of ours has a place for each of many conversations.
  const long = 'x'.repeat(100_000);
  const lab = await schedulerLab(t, {
    wire: () =>
      registerGate(
        'finds',
        (i) => {
          seen.push((i.state as { found?: string } | null)?.found ?? null);
          return Promise.resolve({ wake: true, context: 'Words.', state: { found, long } });
        },
        {
          isTold(_, runId, state) {
            asked.push(`${runId} ${(state as { found: string }).found}`);
            return isTold;
          },
        },
      ),
  });
  const gate = { builtin: 'finds', params: {} };
  await lab.make(automation({ prompt: 'Say what is new.', gate, trigger: every('0 * * * *') }));
  // Whatever else the run has made, the check knows what of it tells what it has found.
  lab.b.worker.next.push(tells());
  await lab.pass(HOUR);
  await lab.pass(HOUR);
  assert.deepEqual(lab.states(), ['failed', 'failed']);
  assert.deepEqual(
    lab.all().map((o) => o.reason),
    ['not_told', 'not_told'],
  );
  assert.deepEqual(seen, [null, null], 'the same is found again');
  [isTold, found] = [true, 'two'];
  lab.b.worker.next.push(tells());
  await lab.pass(HOUR);
  await lab.pass(HOUR);
  assert.deepEqual(seen, [null, null, null, 'two']);
  assert.deepEqual(lab.states(), ['failed', 'failed', 'done', 'nothing_to_do']);
  assert.deepEqual(
    asked,
    lab.runs().map((r, n) => `${r.id} ${n < 2 ? 'one' : 'two'}`),
  );
});

test('gate.for_run: what a check of ours leaves for its run is there until the run is over, also after a crash', async (t) => {
  const big = 'x'.repeat(1_100_000);
  let forRun: Json = { words: 'What Dana wrote.' };
  const lab = await schedulerLab(t, {
    wire: () => registerGate('finds', () => Promise.resolve({ wake: true, context: 'Words.', forRun })),
  });
  const kept = () =>
    lab.b.read((r) => r.prepare("SELECT position FROM cursors WHERE stream GLOB 'for_run:*'").all([])).length;
  const read: unknown[] = [];
  const reads: Script = async (ctx) => {
    read.push(lab.b.read((r) => forRunOf(r, ctx.run)));
    return tells()(ctx);
  };
  await lab.make(
    automation({
      ...{ prompt: 'Say what is new.', gate: { builtin: 'finds', params: {} }, trigger: every('0 * * * *') },
    }),
  );
  lab.b.worker.next.push(untilStopped);
  await lab.pass(HOUR);
  assert.equal(kept(), 1);
  lab.b.worker.next.push(reads);
  await lab.b.crash();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([read, lab.states(), kept()], [[{ words: 'What Dana wrote.' }], ['done'], 0]);

  forRun = big;
  lab.b.worker.next.push(reads);
  await lab.pass(HOUR);
  assert.deepEqual([read.at(-1), lab.states(), kept()], [null, ['done', 'done'], 0], 'too much is not kept');
});

test('prompt.daily: a prompt alone runs once a day, by hand or by the clock', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ prompt: 'Write about the day.', why: WHY, trigger: every('0 10 * * *') }));
  await lab.pass(HOUR);
  assert.deepEqual(lab.states(), ['nothing_to_do']);
  lab.b.tx((x) =>
    lab.b.port('fire')(x, id(), {
      key: 'n:1',
      labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
    }),
  );
  lab.b.tx((x) =>
    x.append({
      type: 'automation.changed',
      payload: { bot: 'primary', slug: 'shop', version: 1, enabled: true, holds: [] },
    }),
  );
  await rest();
  assert.deepEqual(lab.states(), ['nothing_to_do', 'skipped']);
  assert.equal(lab.all()[1]?.reason, 'once_a_day');
  await lab.pass(DAY, HOUR);
  assert.deepEqual(lab.states(), ['nothing_to_do', 'skipped', 'nothing_to_do']);
});

test('fold.during_run', async (t) => {
  const lab = await schedulerLab(t);
  const held = Promise.withResolvers<{ result: string }>();
  lab.scripts.answer = () => (lab.scripts.seen.length === 1 ? held.promise : { result: 'nothing' });
  await lab.make(automation({ trigger: every('0 * * * *') }));
  await lab.pass(HOUR);
  await lab.pass(3 * HOUR, HOUR);
  assert.deepEqual(lab.states(), ['due', 'due', 'coalesced', 'coalesced']);
  const [, next, ...folded] = lab.all();
  assert.deepEqual(
    folded.map((o) => o.foldedInto),
    [next?.id, next?.id],
  );
  held.resolve({ result: 'nothing' });
  await rest();
  assert.deepEqual(lab.states(), ['nothing_to_do', 'nothing_to_do', 'coalesced', 'coalesced']);
  assert.equal((lab.scripts.seen[1]?.input as { missed?: number }).missed, 2);
});

test('holds.pairs: nothing starts while any one stands', async (t) => {
  const lab = await schedulerLab(t);
  const causes = ['owner', 'restore', 'mandate', 'device', 'account:acc_1'];
  await lab.make(automation({ trigger: every('*/5 * * * *') }));
  const holds = () => lab.b.port('holds');
  for (const a of causes)
    for (const b of causes) {
      if (a === b) continue;
      const before = lab.scripts.seen.length;
      lab.b.tx((x) => [a, b].forEach((c) => holds().add(x, id(), c)));
      await lab.pass(5 * MINUTE);
      lab.b.tx((x) => holds().end(x, id(), a));
      await lab.pass(5 * MINUTE);
      assert.equal(lab.scripts.seen.length, before, `${a}, then ${b}`);
      lab.b.tx((x) => holds().end(x, id(), b));
      await lab.pass(5 * MINUTE);
      assert.ok(lab.scripts.seen.length > before, `after ${a} and ${b} it goes on`);
    }
});

test('holds.account: a connection that does not work keeps back what names it, and nothing else', async (t) => {
  const lab = await schedulerLab(t, {
    wire: () =>
      registerTrigger('message', {
        ...{ check: () => undefined, arm: () => undefined, disarm: () => undefined },
        ...{ describe: () => 'when a message comes', firedBy: 'others' as const },
      }),
  });
  const [one, other] = ['acc_01JZZZZZZZZZZZZZZZZZZZZZZ1', 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ2'];
  lab.b.tx((x) => {
    for (const account of [one, other])
      x.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'mail', 'Mail', 'ok', 0, 1, 1, 1, '{}', 0)`,
      ).run([account]);
  });
  const by = (account: string) =>
    automation({ slug: 'by-mail', trigger: { kind: 'message', account, filter: [] } });
  await lab.make(by(one));
  await lab.make(automation({ trigger: every('0 * * * *') }));
  const says = lab.b.port('accountHolds');
  const comes = (key: string) =>
    lab.b.tx((x) => lab.b.port('fire')(x, id('by-mail'), { key, labels: NO_LABELS }));

  lab.b.tx((x) => says.hold(x, one));
  comes('first');
  await lab.pass(HOUR);
  assert.deepEqual([lab.states('by-mail'), lab.states()], [['due'], ['nothing_to_do']]);
  lab.b.tx((x) => says.release(x, other));
  await rest();
  assert.deepEqual(lab.states('by-mail'), ['due'], 'another one works again');
  lab.b.tx((x) => says.release(x, one));
  await rest();
  assert.deepEqual(lab.states('by-mail'), ['nothing_to_do'], 'what came meanwhile is done');

  // A version that names another one waits for the first no more, which may never come back.
  lab.b.tx((x) => says.hold(x, one));
  assert.equal(lab.stored('by-mail').holds.length, 1);
  await lab.make(by(other));
  assert.deepEqual(lab.stored('by-mail').holds, []);
});

test('digest.change_stops: a change on the disk stops it with one notice, and the old file lets it go on', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ trigger: every('0 * * * *') }));
  const path = 'bots/primary/automations/shop/automation.json';
  const old = lab.b.onDisk(path) ?? '';
  lab.b.write(path, old.replace('nothing', 'something'));
  await lab.pass(2 * HOUR, HOUR);
  assert.deepEqual(lab.states(), ['skipped', 'skipped']);
  assert.equal(lab.scripts.seen.length, 0);
  assert.equal(lab.notices('automation_changed').length, 1);
  lab.b.write(path, old);
  await lab.pass(HOUR);
  assert.equal(lab.scripts.seen.length, 1);
});

test('counters.apart: the first failure tells and the next ones do not, the tenth makes it seldom, and a success begins anew', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => Promise.reject(new Error('no'));
  await lab.make(automation({ trigger: every('*/5 * * * *') }));
  await lab.pass(15 * MINUTE, 5 * MINUTE);
  const told = () => [lab.stored().failures, lab.notices('automation_failed').length];
  assert.deepEqual(told(), [3, 1]);
  lab.scripts.answer = () => ({ result: 'nothing' });
  await lab.pass(5 * MINUTE);
  assert.equal(lab.stored().failures, 0);
  lab.scripts.answer = () => Promise.reject(new Error('no'));
  await lab.pass(5 * MINUTE);
  assert.deepEqual(told(), [1, 2], 'at once, and not only when it has failed for days');
  await lab.pass(45 * MINUTE, 5 * MINUTE);
  assert.deepEqual([lab.stored().holds, told()], [[], [10, 3]]);
  const { length } = lab.scripts.seen;
  await lab.pass(55 * MINUTE, 5 * MINUTE);
  assert.equal(lab.scripts.seen.length, length);
  await lab.pass(10 * MINUTE, 5 * MINUTE);
  assert.equal(lab.scripts.seen.length, length + 1);
  assert.deepEqual([lab.stored().unread, lab.stored().budgetHits], [0, 0]);
});

test('unread.count: reports that nobody opened are counted, and opening one ends the count', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => report('Again.');
  await lab.make(automation({ trigger: every('0 * * * *') }));
  await lab.pass(5 * HOUR, HOUR);
  assert.equal(lab.told('text').length, 5);
  assert.deepEqual([lab.stored().unread, lab.stored().holds], [5, []]);
  const { threadId } = lab.stored();
  lab.b.tx((x) =>
    x.putState({ key: `read:${threadId ?? ''}`, value: { seq: 1_000 }, deviceId: lab.b.phone.deviceId }),
  );
  await rest();
  assert.equal(lab.stored().unread, 0);
});

test('jobs.busy_host', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ trigger: every('0 * * * *') }));
  lab.b.host.loadPerCore = 3;
  await lab.pass(HOUR + 9 * MINUTE, MINUTE);
  assert.equal(lab.scripts.seen.length, 0);
  await lab.pass(MINUTE);
  assert.equal(lab.scripts.seen.length, 1, 'after ten minutes it starts anyway');
  await lab.pass(50 * MINUTE, 10 * MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
  lab.b.host.loadPerCore = 0;
  await lab.pass(MINUTE);
  assert.equal(lab.scripts.seen.length, 2);
});

test('jobs.busy_host: while the Mac is short of memory it waits, too', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ trigger: every('0 * * * *') }));
  const memory = { freeBytes: 1_000_000_000, pressure: 2, swappedOutBytes: 0 };
  lab.b.host.memory = memory;
  await lab.pass(HOUR + 5 * MINUTE, MINUTE);
  assert.equal(lab.scripts.seen.length, 0);
  lab.b.host.memory = { ...memory, pressure: 1 };
  await lab.pass(MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
});

for (const [why, away] of [
  ['a start', (lab: SchedulerLab) => lab.b.crash(() => lab.b.clock.set(HOUR + MINUTE))],
  ['a sleep', (lab: SchedulerLab) => Promise.resolve(lab.b.clock.set(HOUR + MINUTE))],
] as const)
  test(`jobs.busy_host: five that were missed are made up for once each, one at a time, after ${why}`, async (t) => {
    const lab = await schedulerLab(t);
    for (const n of [0, 1, 2, 3, 4])
      await lab.make(automation({ slug: `job-${n}`, trigger: every(`${n * 5} * * * *`) }));
    const ends: (() => void)[] = [];
    lab.scripts.answer = () =>
      new Promise((resolve) => {
        ends.push(() => resolve({ result: 'nothing' }));
      });
    await away(lab);
    await lab.pass(MINUTE);
    assert.equal(lab.scripts.seen.length, 0, 'it settles first');
    await lab.pass(2 * MINUTE, MINUTE);
    for (const n of [1, 2, 3, 4, 5]) {
      assert.equal(lab.scripts.seen.length, n, 'the next one waits for the end of this one');
      ends[n - 1]?.();
      await rest();
    }
    assert.deepEqual([lab.scripts.seen.length, lab.scripts.most], [5, 1]);
    for (const n of [0, 1, 2, 3, 4]) assert.deepEqual(lab.states(`job-${n}`), ['nothing_to_do']);
  });

/** The owner presses a button of this notice, and it is answered with that. */
const press = (lab: SchedulerLab, code: string, action: 'run_now'): void =>
  lab.b.tx((x) => {
    const row = x
      .prepare("SELECT * FROM cards WHERE state = 'open' AND json_extract(body, '$.code') = ?")
      .get([code]);
    const card = cardRecord(row ?? assert.fail(`no notice ${code}`));
    noticeActs.get(code)?.act(x, card, action, { deviceId: lab.b.phone.deviceId } as never);
    x.updateCard(card.id, { state: 'resolved', resolvedBy: lab.b.phone.deviceId });
  });

test('missed.told: work for one time that came too late says so once, and one tap runs it', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ trigger: { kind: 'once', at: NINE + HOUR } }));
  await lab.b.crash(() => lab.b.clock.set(3 * DAY));
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([lab.states(), lab.stored().enabled], [['skipped'], false]);
  const [said, ...more] = lab.notices('automation_missed');
  assert.match(said ?? '', /“Look at the shop” was due on Monday, 18 January 2027 at 10:00.* Run it now\?/);
  assert.deepEqual(more, []);
  press(lab, 'automation_missed', 'run_now');
  await rest();
  assert.deepEqual([lab.scripts.seen.length, lab.states()], [1, ['skipped', 'nothing_to_do']]);
  assert.equal(lab.stored().enabled, false, 'it was for one time');
  await lab.pass(DAY, HOUR);
  assert.equal(lab.notices('automation_missed').length, 1);
});

test('missed.told: the same when it had begun to wait for money and waited too long', async (t) => {
  const lab = await schedulerLab(t);
  lab.limits(0, 0);
  await lab.make(
    automation({ prompt: 'Write the report.', why: WHY, trigger: { kind: 'once', at: NINE + HOUR } }),
  );
  await lab.pass(2 * HOUR, HOUR);
  assert.deepEqual([lab.states(), lab.notices('automation_missed')], [['due'], []]);
  await lab.pass(DAY, HOUR);
  assert.deepEqual([lab.states(), lab.stored().enabled], [['skipped'], false]);
  assert.equal(lab.notices('automation_missed').length, 1);
});

test('missed.told: one that failed at its one time is offered again', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => Promise.reject(new Error('no'));
  await lab.make(automation({ trigger: { kind: 'once', at: NINE + HOUR } }));
  await lab.pass(HOUR);
  assert.deepEqual([lab.states(), lab.stored().enabled], [['failed'], false]);
  lab.scripts.answer = () => report('Here it is.');
  press(lab, 'automation_missed', 'run_now');
  await rest();
  assert.deepEqual(lab.told('text'), ['Here it is.']);
});

test('broken.alone: one that cannot be judged fails by itself, and the reminders go on', async (t) => {
  let isThere = true;
  const lab = await schedulerLab(t, {
    wire(h) {
      h.provide('taskForm', () => (isThere ? { form: 'code', reason: 'Code alone.' } : null));
    },
  });
  const task = { name: 'dishes', inputs: {} };
  await lab.make(automation({ slug: 'taught', task, trigger: every('0 * * * *') }));
  isThere = false;
  lab.b.tx((x) =>
    lab.b
      .port('reminders')
      .make(
        x,
        { text: 'Stretch', when: { at: '2027-01-18T10:01' }, space: 'personal', slug: 'r-stretch' },
        { bot: 'primary', by: 'owner', labels: NO_LABELS, given: [] },
      ),
  );
  await lab.pass(HOUR + 2 * MINUTE, MINUTE);
  assert.deepEqual([lab.states('taught'), lab.told('reminder')], [['failed'], ['Stretch']]);
  await lab.pass(2 * HOUR, HOUR);
  assert.deepEqual([lab.stored('taught').failures, lab.notices('automation_failed').length], [3, 1]);
});

test('broken.alone: a signed edit of a file that cannot run here is not approved, and says why', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ prompt: 'Write about the day.', why: WHY }));
  const before = lab.stored();
  const path = 'bots/primary/automations/shop/automation.json';
  const text = JSON.stringify(automation({ task: { name: 'dishes', inputs: {} } }));
  const signed = { body: '{}', keyId: 'key_1', signature: '', diff: '' };
  lab.b.tx((x) =>
    lab.b.port('homeRepo').commitIn(x, {
      ...{ verb: 'edit', files: [{ path, text }], origin: 'owner' },
      ...{ actor: { kind: 'owner', deviceId: lab.b.phone.deviceId }, signed },
    }),
  );
  assert.equal(lab.stored().approvedVersion, before.approvedVersion);
  assert.match(lab.notices('automation_changed')[0] ?? '', /cannot run as you changed it/);
  await lab.pass(DAY);
  assert.deepEqual(lab.states(), ['skipped']);
  assert.equal(lab.notices('automation_changed').length, 1);
});
