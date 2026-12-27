import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signed } from '../support/engine-start.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import {
  LEE,
  connectTelegram,
  hears,
  idOf,
  reads,
  says,
  shows,
  telegramDesk,
} from '../support/fake-telegram/desk.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';

for (const trains of ['yes', 'unknown'] as const)
  test(`tg.provider_gate: a provider of which it is said “${trains}” sees nothing of a chat, no matter which way it would come`, async (t) => {
    const x = await telegramDesk(t, { background: true });
    const { d, next } = x;
    const link = await connectTelegram(x);
    const { id } = link;
    /** The owner signs anew what may go to the provider of all models here. */
    const entry = (value: 'yes' | 'unknown' | 'no'): void =>
      d.store.tx((tx) => {
        const at = { kind: 'provider_entry', key: 'personal/fake' };
        const [now] = d.rows(
          "SELECT value FROM policy_items WHERE kind = ? AND key = ? AND state = 'in_force'",
          at.kind,
          at.key,
        );
        const had = JSON.parse(String(now?.['value'])) as Record<string, string>;
        signed(tx, { ...at, value: { ...had, trains: value }, at: d.host.clock.now() });
      });
    const seen = (from: number): string => d.script.seen.slice(from).map(textOf).join('\n');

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
      () =>
        d.rows("SELECT 1 FROM watches WHERE source = 'message:telegram' AND state IS NOT NULL").length > 0,
    );
    const states = (): string[] =>
      d
        .rows("SELECT state FROM occurrences WHERE automation = 'lee' ORDER BY id")
        .map((o) => String(o['state']));
    const isOver = (n: number) => (): boolean =>
      states().length === n && !states().some((s) => s === 'due' || s === 'running');

    // With a provider that does not train on it all of it works, so that what is missing below is missing for this reason.
    const start = d.script.seen.length;
    await hears(x, link, LEE, 'Canary-one is at six.');
    await until('its work is over', isOver(1));
    const thread = await d.thread();
    const history = reads('history', { account: id, chat: idOf(LEE) });
    next.push(history, says('Lee wrote that canary-one is at six.'));
    assert.equal(await d.ask(thread, 'What did Lee write?'), 'succeeded');
    assert.match(seen(start), /Canary-one/);

    entry(trains);
    const from = d.script.seen.length;
    await hears(x, link, LEE, 'Canary-two is at seven.');
    await until('a second piece of work was started', () => states().length === 2);
    next.push(history, says('Lee wrote.'));
    assert.notEqual(await d.ask(thread, 'And now?'), 'succeeded');
    assert.notEqual(await d.ask(await d.thread(), 'What did Lee write?'), 'succeeded');
    await d.waited(10 * 60_000);
    assert.doesNotMatch(seen(from), /canary/i);

    // What the chat with the bot still says of it is as private once the account is gone.
    await d.phone.change('DELETE', `/accounts/${id}`);
    await shows(x, id, 'that it is gone', (v) => v === undefined);
    assert.notEqual(await d.ask(thread, 'What was it about?'), 'succeeded');
    assert.doesNotMatch(seen(from), /canary/i);

    entry('no');
    next.length = 0;
    const after = d.script.seen.length;
    assert.equal(await d.ask(thread, 'What was it about?'), 'succeeded');
    assert.match(seen(after), /canary-one/);
  });
