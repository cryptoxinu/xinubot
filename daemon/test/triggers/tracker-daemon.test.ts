import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { GUIDE } from '../../src/tools/schedule/index.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { calls, says, textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { beginNow } from '../support/triggers-now.ts';
import { trackerDay } from '../trackers/support/day.ts';

const CARD = calls({ name: 'send_card', args: { op: 'text', markdown: 'Bring the figures to Birch.' } });
const schedule = (operation: string, args: JsonObject = {}): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name: 'schedule', operation, args } });
const TRIGGER = {
  ...{ kind: 'tracker' as const, space: 'personal', collection: 'pipeline' },
  when: { op: 'updated' as const, field: 'stage', equals: 'meeting' },
};
const PREPARE = 'Say what to bring to the firms that are at a meeting now.';

async function start(t: TestContext, turns: Turn[]) {
  const x = await trackerDay(t, turns);
  for (const part of ['scheduler', 'triggers'])
    assert.equal(await x.host.need(part), 'ready', x.lines.slice(-8).join(''));
  x.tracker('pipeline');
  const edit = (op: JsonObject): Promise<JsonObject> =>
    x.phone.change('POST', '/trackers/personal/pipeline/records', { op });
  const add = async (firm: string): Promise<string> => {
    const { id } = await edit({ type: 'upsert', values: { firm, stage: 'lead' } });
    return typeof id === 'string' ? id : assert.fail('nothing was written');
  };
  const moves = (recordId: string, stage: string, rev = 1): Promise<JsonObject> =>
    edit({ type: 'upsert', recordId, rev, values: { stage } });
  return { x, app: automationApp(x.phone), add, moves };
}

test('daemon.tracker_trigger: asked for in a chat and signed, a row that the owner moves starts it once', async (t) => {
  const { x, app, add, moves } = await start(t, [
    schedule('guide'),
    schedule('create', {
      automation: { name: 'Before a meeting', slug: 'before', prompt: PREPARE, trigger: TRIGGER },
    }),
    says('I will tell you.'),
    CARD,
    says('Done.'),
  ]);
  const [alder, birch] = [await add('Alder'), await add('Birch')];
  const thread = await x.thread();
  assert.equal(await x.ask(thread, 'Tell me what to bring when a firm comes to a meeting.'), 'needs_owner');
  assert.match(GUIDE, /"kind":"tracker"/);
  assert.match(x.script.seen[1]?.blocks.at(-1)?.body ?? '', /"kind\\*":\\*"tracker/);
  assert.equal(await x.settled(await x.approve(), 'needs_owner'), 'succeeded', x.lines.slice(-8).join(''));
  const shown = await app.one('before');
  assert.deepEqual([shown.enabled, x.rows('SELECT id FROM occurrences')], [true, []]);

  await moves(alder, 'contacted');
  await moves(birch, 'meeting');
  await until('it is done', () => x.rows("SELECT id FROM occurrences WHERE state = 'done'").length === 1);
  const [revision] = x.rows('SELECT change_id FROM record_history WHERE record_id = ? AND rev = 2', birch);
  assert.deepEqual(
    x.rows('SELECT trigger_key FROM occurrences').map((o) => o['trigger_key']),
    [`r:personal/pipeline/${String(revision?.['change_id'])}/`],
  );
  assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
  const [asked] = x.script.seen.slice(3).map(textOf);
  assert.match(asked ?? '', /Birch/);
  assert.doesNotMatch(asked ?? '', /Alder/, 'only the rows that are so now');
  const [run] = x.rows(
    "SELECT h.labels FROM runs r JOIN threads h ON h.id = r.thread_id WHERE r.source = 'automation'",
  );
  const labels = JSON.parse(String(run?.['labels'])) as { privateSources: string[] };
  assert.ok(labels.privateSources.includes('tracker:personal/pipeline'));
  x.script.check();
});

test('daemon.tracker_killed: killed around the look, the daemon that comes next does it once', async (t) => {
  for (const point of ['before_watch_move', 'amid_watch_move', 'after_watch_move'])
    await t.test(point, async (t) => {
      const { x, app, add, moves } = await start(t, [CARD, says('Done.')]);
      const birch = await add('Birch');
      const { ref } = await app.put(
        automation({ slug: 'before', name: 'Before a meeting', prompt: PREPARE, trigger: TRIGGER }),
      );
      await app.enable(ref);
      // The row moves while the owner holds what waits for it, so nobody has looked before the process does.
      await app.state('before', 'pause');
      await moves(birch, 'meeting');
      x.phone.drop();
      const first = await x.asProcess({ XINU_FAULT: `${point}:1` });
      await beginNow(x.phone);
      // The process may be gone before it has answered.
      await app.enable(ref).catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      const second = await x.asProcess();
      await beginNow(x.phone);
      // What had fired before the start is made up for after two minutes, or as soon as the owner asks for it.
      if (point === 'after_watch_move') await app.run('before');
      const end = performance.now() + 60_000;
      while ((await app.one('before')).last?.state !== 'done') {
        assert.ok(performance.now() < end, second.lines().slice(-20).join('\n'));
        await x.phone.sync();
      }
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(x.rows("SELECT id FROM occurrences WHERE trigger_key LIKE 'r:%'").length, 1);
      assert.equal(x.rows("SELECT id FROM runs WHERE source = 'automation'").length, 1);
      assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
    });
});
