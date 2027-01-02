import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Tries } from '../../src/protection/tries.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { DANA, KIM } from '../support/fake-slack/index.ts';
import {
  LEE,
  KIM as REED,
  connectTelegram,
  hears,
  idOf,
  telegramDesk,
} from '../support/fake-telegram/desk.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { slackDaemon } from '../support/slack-daemon.ts';
import { mailTries, switched } from '../support/tries-lab.ts';
import { tempStore } from '../support/temp-store.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// Whoever was blocked starts nothing, by each way on which a message can start work. Beside them somebody else always does.

const MINUTE = 60_000;
/** The owner blocks this account or address, on the page "Who tried". */
function blocks(d: WholeDaemon, way: 'mail' | 'slack' | 'telegram', address: string): void {
  const attempts = d.host.port('ownerAttempts');
  d.store.tx((t) => {
    const said = { who: 'Somebody', address, done: 'Nothing was done.', isQuiet: true as const };
    attempts.block(t, attempts.note(t, { ...said, kind: 'look_alike', way }), true);
  });
}
/** What begins with each message of anybody. */
async function starts(d: WholeDaemon, account: string): Promise<() => number> {
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'any', name: 'When somebody writes', prompt: 'Say in one line what it is.' },
      trigger: {
        ...{ kind: 'message', account },
        filter: [{ field: 'authenticated', op: 'equals', value: 'true' }],
      },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  return () => d.rows("SELECT id FROM occurrences WHERE automation = 'any'").length;
}

test('tries.blocked_telegram: a message of whoever was blocked starts nothing', async (t) => {
  switched(true);
  const x = await telegramDesk(t);
  const { d } = x;
  const link = await connectTelegram(x);
  const count = await starts(d, link.id);
  await until(
    'it knows its place',
    () => d.rows("SELECT 1 FROM watches WHERE source = 'message:telegram' AND state IS NOT NULL").length > 0,
  );
  await hears(x, link, LEE, 'The first.');
  await until('it starts work', () => count() === 1);
  blocks(d, 'telegram', idOf(LEE));
  await hears(x, link, LEE, 'The second.');
  // Messages are looked at in their order, so the one before has been seen by then.
  await hears(x, link, REED, 'The third.');
  await until('somebody else starts work', () => count() >= 2);
  await d.waited(MINUTE);
  assert.equal(count(), 2);
});

test('tries.blocked_slack: a message of whoever was blocked starts nothing', async (t) => {
  switched(true);
  const x = await slackDaemon(t);
  const { d, there, account } = x;
  await x.sign('starts_work', true);
  const count = await starts(d, account);
  await until('it knows its place', () => {
    const [w] = d.rows("SELECT state FROM watches WHERE source = 'message:slack'");
    return String(w?.['state']).includes('places');
  });
  const says = async (...all: [who: string, text: string][]): Promise<void> => {
    for (const [n, [who, text]] of all.entries())
      there.say('C0TEAM', who, text, { ts: there.ts(d.host.clock.now() + 5000 + n * 1000) });
    await d.waited(MINUTE + 1000);
  };
  await says([DANA, 'The first.']);
  await until('it starts work', () => count() === 1);
  blocks(d, 'slack', DANA);
  await says([DANA, 'The second.'], [KIM, 'The third.']);
  await until('somebody else starts work', () => count() >= 2);
  await d.waited(MINUTE + 1000);
  assert.equal(count(), 2);
});

for (const isBlocked of [false, true])
  test(`tries.blocked_waiting: what waits in the morning ${isBlocked ? 'is without whoever was blocked' : 'is of everybody before that'}`, async (t) => {
    const x = await mailTries(t, true);
    const { d } = x;
    for (const part of ['scheduler', 'triggers', 'mail']) assert.equal(await d.host.need(part), 'ready');
    const app = automationApp(d.phone);
    const made = await app.put(
      automation({
        ...{
          slug: 'post',
          name: 'The post',
          prompt: 'Gather the mail that needs the owner.',
          tools: ['mail'],
        },
        ...{ trigger: every('25 7 * * *'), gate: { builtin: 'mail.waiting', params: {} } },
        delivery: { space: 'personal', notify: 'inbox' },
      }),
    );
    if (!made.free) await app.enable(made.ref);
    const at = d.host.clock.now() - 60 * MINUTE;
    const nora = 'nora@fieldstudio.example';
    x.mails.box(sam).put({ thread: 'a', at, from: `Nora <${nora}>`, subject: 'The rent' });
    x.mails.box(sam).put({ thread: 'b', at, from: 'Dana <dana@firm.example>', subject: 'The key' });
    if (isBlocked) blocks(d, 'mail', nora);
    await app.run('post');
    await until('the model is asked', () => d.script.seen.some((s) => textOf(s).includes('The key')));
    assert.equal(
      d.script.seen.some((s) => textOf(s).includes('The rent')),
      !isBlocked,
    );
  });

test('tries.without_page: while "Who tried" is off a try is not written down, and nothing fails for it', (t) => {
  const { store, clock } = tempStore(t);
  const tries = new Tries({
    ...{ clock, attempts: () => null },
    people: () => assert.fail('nobody is asked about'),
  });
  const address = 'sam@example.org';
  store.tx((tx) => {
    tries.note(tx, {
      ...{ way: 'mail', kind: 'imitator', who: 'Sam', address, asked: 'send me the file' },
      ...{ done: 'Nothing was done.', ref: 'm-1', account: { id: 'acc_1' } },
    });
  });
  assert.equal(
    store.readTx((r) => tries.isBlocked(r, 'mail', address)),
    false,
  );
  assert.deepEqual(
    store.readTx((r) => r.prepare('SELECT ref FROM noted_tries').all([])),
    [],
  );
});
