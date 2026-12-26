import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SendTarget } from '@xinu/proto';
import { rowOf, signInOf } from '../../src/connections/rows.ts';
import { isOn } from '../../src/connectors/mail/switches.ts';
import type { Automation, Trigger } from '../../src/scheduler/automation.ts';
import { findSource } from '../../src/scheduler/triggers/port.ts';
import { ANY } from '../support/mail-watch.ts';
import { switchMail } from '../support/mail-daemon.ts';
import { newMac } from '../support/new-mac.ts';
import { ACCOUNT, accountRow, insert } from '../support/seed-rows.ts';
import { onNewMac, pairAgain, resume, usedDaemon } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const SWITCHES = ['sends', 'starts_work'] as const;
const ADDRESS = 'sam@acorn.example';
const both = (d: WholeDaemon): boolean[] =>
  d.store.readTx((r) => SWITCHES.map((of) => isOn(r, ACCOUNT.mail, of)));

test('restore.mail_switches: on the new Mac no mail goes out and none starts work, whatever was signed on the old one', async (t) => {
  let was: boolean[] = [];
  const used = await usedDaemon(t, {
    async before(d) {
      const address = { address: ADDRESS, ownAddresses: [ADDRESS], name: 'Sam' };
      const row = { backend: 'imap', use: 'read', pollSeconds: 60, ...address };
      insert(d.store, 'accounts', [accountRow(ACCOUNT.mail, 'mail', row)]);
      const readUnder = d.store.readTx((r) => signInOf(r, rowOf(r, ACCOUNT.mail)));
      const note = "UPDATE accounts SET config = json_set(config, '$.readUnder', ?) WHERE id = ?";
      d.store.tx((tx) => tx.prepare(note).run([readUnder, ACCOUNT.mail]));
      for (const of of SWITCHES) await switchMail(d, ACCOUNT.mail, of);
      was = both(d);
    },
  });
  assert.deepEqual(was, [true, true]);

  const d = await onNewMac(t, newMac(t, used), []);
  // Until the owner has read what the restore did and goes on, everything rests.
  await resume(await pairAgain(d, used.d.phone));
  for (const name of ['mail', 'scheduler'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  assert.equal(d.rows('SELECT id FROM accounts WHERE id = ?', ACCOUNT.mail).length, 1, 'the account is gone');
  assert.deepEqual(both(d), [false, false]);
  // As if the owner had signed in again, so that nothing else keeps it.
  d.store.tx((tx) => tx.prepare("UPDATE accounts SET state = 'ok', paused = 0").run());
  const target = {
    ...{ channel: 'mail', account: ACCOUNT.mail, from: { address: ADDRESS }, to: ['dana@holt.example'] },
    ...{ cc: [], bcc: [], subject: 'The key', attachments: [] },
  } as unknown as SendTarget;
  assert.equal(await d.host.port('mail').sender.canSend?.(target), 'switched_off');
  const trigger = { kind: 'message', account: ACCOUNT.mail, filter: ANY } as unknown as Trigger;
  const watch = {
    ...{ bot: 'primary', slug: 'on-mail', member: 0, trigger, space: 'personal' },
    a: { slug: 'on-mail', trigger } as unknown as Automation,
  };
  const look = await findSource('message:mail')?.poll(watch, null, new AbortController().signal);
  // It has no place in the mailbox, and only knows since when it waits.
  const { armed, ...rest } = look?.state as { armed: number };
  assert.deepEqual([look?.firings, typeof armed, rest], [[], 'number', { isOff: true }]);
  await d.stop();
});
