import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import {
  LEE,
  type Shown,
  connectTelegram,
  drafts,
  hears,
  idOf,
  onItsOwn,
  telegramDesk,
  texts,
} from '../support/fake-telegram/desk.ts';
import { inLanes } from '../support/fault-harness.ts';
import { tapSend } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';

/** Together 100 kills in each test. An account sends no more than 20 messages in a day. */
const LANES = [1, 2, 3, 4, 5];
const ROUNDS = Array.from({ length: 20 }, (_, n) => n);
const START_MS = 60_000;

/**
 * Makes the lanes ready one after the other, as a daemon that starts in here cuts this whole process off the network until
 * it serves. Then the daemons that are killed, programs of their own, run side by side.
 */
async function together(ready: (lane: number) => Promise<() => Promise<void>>): Promise<void> {
  const works: (() => Promise<void>)[] = [];
  for (const lane of LANES) works.push(await ready(lane));
  await inLanes(works.length, works, (work) => work());
}

/** The daemon dies at any moment while messages come in, and each of them starts one piece of work. */
async function reading(t: TestContext, lane: number): Promise<() => Promise<void>> {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const { bot, id, connection } = link;
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'lee', name: 'When Lee writes', prompt: 'Say in one line what Lee wants.' },
      trigger: {
        ...{ kind: 'message', account: id },
        filter: [{ field: 'from', op: 'equals', value: idOf(LEE) }],
      },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  await until(
    'it knows its place',
    () => d.rows("SELECT 1 FROM watches WHERE source = 'message:telegram' AND state IS NOT NULL").length > 0,
  );
  const env = await onItsOwn(x);
  return async () => {
    const sent: number[] = [];
    for (const n of ROUNDS) {
      const running = await d.asProcess(env);
      for (let k = 0; k < 3; k += 1)
        sent.push(api.write(bot, { chat: LEE, connection, text: `Number ${sent.length}` }));
      // Another moment in each round, from before the answer has come to long after it was dealt with.
      await wait((n * 61 + lane * 23) % 600);
      running.child.kill('SIGKILL');
      await running.ended;
    }
    const last = await d.asProcess(env);
    await until('it has them all', () => api.isQuiet(bot), START_MS);
    // The next look for work, which comes at once after a message, has taken them all by then.
    await wait(5000);
    last.child.kill('SIGKILL');
    await last.ended;
    assert.deepEqual(
      texts(d),
      sent.map((_, n) => `Number ${n}`),
    );
    const keys = d
      .rows("SELECT trigger_key FROM occurrences WHERE automation = 'lee'")
      .map((r) => String(r['trigger_key']));
    const started = sent.map((n) => keys.filter((key) => key.endsWith(`:${LEE.id}:${n}`)).length);
    assert.deepEqual(
      started,
      sent.map(() => 1),
    );
  };
}

test('tg.kills: killed 100 times while it reads, each message is kept once, in order, and starts its work once', async (t) => {
  await together((lane) => reading(t, lane));
});

const POINTS = ['after_dispatch_commit', 'after_effect_call'] as const;

/** The daemon dies right before a message goes, or right after the service has it. */
async function sending(t: TestContext): Promise<() => Promise<void>> {
  const x = await telegramDesk(t);
  const { d, api } = x;
  const link = await connectTelegram(x);
  const cards: Shown[] = [];
  for (const n of ROUNDS) {
    const friend = { id: 7_100_000 + n, first_name: 'Friend', last_name: `Number ${n}` };
    await hears(x, link, friend, 'Are you there?');
    cards.push(await drafts(x, link.id, friend, `Answer ${n}.`));
  }
  const env = await onItsOwn(x);
  return async () => {
    const went: string[] = [];
    for (const [n, card] of cards.entries()) {
      const point = POINTS[n % POINTS.length] ?? POINTS[0];
      const running = await d.asProcess({ ...env, XINU_FAULT: `${point}:1` });
      await tapSend(d, card);
      assert.equal((await running.ended).signal, 'SIGKILL');
      if (point === 'after_effect_call') went.push(card.text);
      assert.deepEqual(
        api.taken.map((m) => m['text']),
        went,
        `round ${n}, ${point}`,
      );
    }
    const asked = api.count('getUpdates');
    await d.asProcess(env);
    await until('it reads again', () => api.count('getUpdates') > asked, START_MS);
    // Longer than the time to take a message back, and the wait between two.
    await wait(20_000);
    assert.deepEqual(
      api.taken.map((m) => m['text']),
      went,
    );
  };
}

test('tg.kills: killed 100 times around the moment a message leaves, and none goes twice', async (t) => {
  await together(() => sending(t));
});
