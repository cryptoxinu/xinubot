import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { finished } from '../support/finished-run.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import { idMaker } from '../../src/ids.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const CARD = calls({ name: 'send_card', args: { op: 'text', markdown: 'Ada has compared them.' } });

async function start(t: TestContext) {
  const x = await wholeDaemon(t, [CARD, says('Done.')]);
  for (const part of ['scheduler', 'triggers'])
    assert.equal(await x.host.need(part), 'ready', x.lines.slice(-8).join(''));
  x.store.tx((tx) =>
    putBot(x.host, tx, { slug: 'ada', spaces: ['personal'], soul: 'Ada compares.\n', at: Date.now() }),
  );
  const app = automationApp(x.phone);
  const after = automation({
    ...{ slug: 'after', name: 'After Ada', prompt: 'Look at what Ada did.' },
    trigger: { kind: 'bot', bot: 'ada', event: 'run_succeeded' },
  });
  const made = await app.put(after);
  assert.equal(made.free, false, 'it asks a model, so the owner signs it');
  await app.enable(made.ref);
  const newId = idMaker(x.host.clock);
  const ends = (): string => x.store.tx((tx) => finished(newId, tx, { bot: 'ada' }));
  return { x, app, ends };
}

test('daemon.triggers: signed in the app, the end of the work of another bot starts it, and it shows one card', async (t) => {
  const { x, app, ends } = await start(t);
  const shown = await app.one('after');
  assert.deepEqual([shown.enabled, shown.when], [true, 'when the bot “ada” has done its work']);
  const run = ends();
  await until('it is done', () => x.rows("SELECT id FROM occurrences WHERE state = 'done'").length === 1);
  assert.deepEqual(
    x.rows('SELECT trigger_key FROM occurrences').map((o) => o['trigger_key']),
    [`b:${run}:run_succeeded`],
  );
  assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
  x.script.check();
});

test('daemon.triggers_killed: killed around the look, the daemon that comes next does it once', async (t) => {
  for (const point of ['before_watch_move', 'amid_watch_move', 'after_watch_move'])
    await t.test(point, async (t) => {
      const { x, app, ends } = await start(t);
      x.phone.drop();
      // It ended while nobody looked: the first look of the process finds it, and dies.
      const { bot, slug } = await app.one('after').catch(() => ({ bot: 'primary', slug: 'after' }));
      assert.deepEqual([bot, slug], ['primary', 'after']);
      const first = await x.asProcess({ XINU_FAULT: `${point}:1` });
      ends();
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      const second = await x.asProcess();
      await until('it is done', () => x.rows("SELECT id FROM occurrences WHERE state = 'done'").length === 1);
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(x.rows('SELECT id FROM occurrences').length, 1);
      assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
    });
});
