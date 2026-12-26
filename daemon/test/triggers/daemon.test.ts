import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { finished } from '../support/finished-run.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import { idMaker } from '../../src/ids.ts';
import { beginNow } from '../support/triggers-now.ts';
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
  return { x, app, ends, ref: made.ref };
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
      const { x, app, ends, ref } = await start(t);
      // It ends while the owner holds what waits for it, so nobody has looked before the process does.
      await app.state('after', 'pause');
      ends();
      x.phone.drop();
      const first = await x.asProcess({ XINU_FAULT: `${point}:1` });
      await beginNow(x.phone);
      // The process may be gone before it has answered.
      await app.enable(ref).catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      const second = await x.asProcess();
      await beginNow(x.phone);
      // What had fired before the start is made up for after two minutes, or as soon as the owner asks for it.
      if (point === 'after_watch_move') await app.run('after');
      const end = performance.now() + 60_000;
      while ((await app.one('after')).last?.state !== 'done') {
        if (performance.now() > end) {
          const lines = second.lines().slice(-40);
          // Nobody else can read the database while a daemon is at work.
          await second.helper.call('daemon.shutdown', {});
          await second.ended;
          const [due, watched] = [x.rows('SELECT * FROM occurrences'), x.rows('SELECT * FROM watches')];
          assert.fail(JSON.stringify({ due, watched, lines }));
        }
        await x.phone.sync();
      }
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(x.rows("SELECT id FROM occurrences WHERE trigger_key LIKE 'b:%'").length, 1);
      assert.equal(x.rows("SELECT id FROM runs WHERE source = 'automation'").length, 1);
      assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
    });
});
