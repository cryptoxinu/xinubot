import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { retireQueued } from '../../src/scheduler/triggers/rows.ts';
import { MINUTE } from '../support/scheduler-lab.ts';
import { ACCOUNTS, Feed, byMail, bySlack, triggersLab, watches } from '../support/triggers-lab.ts';

test('group.retire: the same key in another account or connector stays in the follow-up', async (t) => {
  const [mail, slack] = [new Feed(), new Feed()];
  const lab = await triggersLab(t, { 'message:mail': mail, 'message:slack': slack });
  const other: Trigger = { kind: 'message', account: ACCOUNTS.calendar, filter: [] };
  lab.b.tx((tx) => tx.prepare("UPDATE accounts SET kind = 'slack' WHERE id = ?").run([other.account]));
  await lab.make(watches('either', { kind: 'group', any: [bySlack, other, byMail] }));
  mail.add('first');
  await lab.tell('message:mail');
  slack.add('same', { from: 'chat' });
  await lab.tell('message:slack');
  mail.add('same', { from: 'mail' });
  await lab.tell('message:mail');
  const pending = () =>
    lab
      .all('either')
      .filter((o) => o.state === 'due' || o.state === 'coalesced')
      .map((o) => o.key)
      .sort();
  assert.deepEqual(pending(), ['m0:same', 'm1:same', 'm2:same']);
  lab.b.tx((tx) =>
    retireQueued(tx, 'message:slack', ACCOUNTS.slack, (key) => key === 'same', lab.b.clock.now()),
  );
  assert.deepEqual(pending(), ['m1:same', 'm2:same']);
  await lab.pass(MINUTE);
  assert.deepEqual(
    lab.scripts.seen.map((s) => s.input.events.map((e) => e['from'] ?? e['key']).sort()),
    [['first'], ['chat', 'mail']],
  );
});
