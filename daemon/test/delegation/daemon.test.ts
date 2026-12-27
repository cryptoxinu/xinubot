import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, TaskRecord } from '@xinu/proto';
import { textTokens } from '../../src/prompt/estimate.ts';
import { signed } from '../support/engine-start.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** Longer than any test waits. */
const NEVER_MS = 600_000;
const never = (): Turn => ({ events: [{ stall_ms: NEVER_MS }, { stop: 'end' }] });

/** What the whole of the tools may take of a prefix. */
const TOOLS_SHARE = 3_200;

test('the started daemon: a task that crosses waits for the signature, a question lives through a kill, and Stop ends a task', async (t) => {
  let asked = 0;
  const isAda = (seen: Seen): boolean => seen.head.some((h) => h.body.includes('Ada compares offers.'));
  const ada = (text: string): Turn => {
    if (text.includes('Which offer is the best?'))
      return ++asked === 1 ? never() : says('The second one, by far.');
    if (text.includes('Watch the prices.')) return never();
    return says('I have compared all three.');
  };
  const wants: [asks: string, tool: Turn, then: string][] = [
    [
      'Give it to Ada',
      call('task', { op: 'handoff', bot: 'ada', space: 'work', body: 'Compare the three offers.' }),
      'Ada has it.',
    ],
    [
      'Ask Ada',
      call('consult_bot', { op: 'consult', bot: 'ada', question: 'Which offer is the best?' }),
      'Ada says: the second one.',
    ],
    [
      'Have her watch',
      call('task', { op: 'handoff', bot: 'ada', body: 'Watch the prices.' }),
      'Ada watches them.',
    ],
  ];
  /** The talk is one, so the newest word of the owner counts, and whether a tool has answered since. */
  const primary = (text: string): Turn => {
    const at = (asks: string): number => text.lastIndexOf(asks);
    const [newest] = wants.toSorted((x, y) => at(y[0]) - at(x[0]));
    assert.ok(newest);
    const [asks, tool, then] = newest;
    return text.slice(at(asks)).includes('tool_result') ? says(then) : tool;
  };
  const d = await wholeDaemon(t, (seen) => (isAda(seen) ? ada : primary)(textOf(seen)), {
    spaces: ['personal', 'work'],
  });
  const tail = (): string => d.lines.slice(-10).join('');
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', tail());
  // The owner lets the model see both spaces; without that nothing could cross at all.
  const entries = d.rows("SELECT key, value FROM policy_items WHERE kind = 'provider_entry'");
  d.store.tx((tx) => {
    for (const e of entries) {
      const value = { ...(JSON.parse(String(e['value'])) as JsonObject) };
      value['dataClasses'] = ['public', 'personal', 'work'];
      signed(tx, { kind: 'provider_entry', key: String(e['key']), value, at: Date.now(), version: 1 });
    }
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal', 'work'], soul: 'Ada compares offers.\n', at: Date.now() },
    });
  });
  const tasks = async (query = ''): Promise<TaskRecord[]> =>
    (await d.phone.call('GET', `/tasks${query}`))['tasks'] as unknown as TaskRecord[];

  // The words of the bot go to the other space only with the signature of the owner on them.
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Give it to Ada for work.'), 'needs_owner', tail());
  assert.deepEqual(await tasks(), []);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval'");
  assert.match(String(card?.['body']), /Compare the three offers\./);
  assert.match(String(card?.['body']), /personal[^]*work|work[^]*personal/);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', tail());
  const isDone = (): boolean => d.rows("SELECT 1 FROM tasks WHERE state = 'done'").length === 1;
  await until('the task is done', isDone);
  const [crossed] = await tasks('?space=work&state=done');
  assert.deepEqual(await tasks('?bot=primary&space=work'), [crossed]);
  assert.deepEqual(await tasks('?bot=ada&space=work'), [crossed]);
  assert.deepEqual(await tasks('?bot=another'), []);
  assert.deepEqual(
    [crossed?.fromBot, crossed?.toBot, crossed?.space, crossed?.mode],
    ['primary', 'ada', 'work', 'ask'],
  );
  const own = d.rows('SELECT role, blocks FROM messages WHERE thread_id = ? ORDER BY n', thread);
  assert.match(String(own.at(-1)?.['blocks']), /given to Ada, is done\./);
  assert.ok(!own.some((m) => String(m['blocks']).includes('compared all three')), 'its report stays there');

  // With the tools that ship, all of them together keep to their share of the prefix.
  const [first] = d.script.seen;
  for (const name of ['task', 'consult_bot', 'spawn_task']) assert.ok(first?.tools.includes(name), name);
  const offered = (first?.head ?? []).filter((h) =>
    first?.tools.some((n) => h.body.includes(`"name":"${n}"`)),
  );
  const sizes = offered.map((h) => `${textTokens(h.body)} ${h.body.slice(0, 40)}`).join('\n');
  assert.ok(offered.length > 0 && textTokens(offered.map((h) => h.body).join('')) <= TOOLS_SHARE, sizes);

  // Killed while the one waits for the other. The next start goes on with both, and there is one answer.
  const doomed = await d.asProcess();
  const { runId } = await d.phone.send(thread, 'Ask Ada which one.');
  await until('the other bot thinks', () => asked === 1);
  doomed.child.kill('SIGKILL');
  await doomed.ended;
  const stood = d.rows('SELECT state, needs FROM runs WHERE id = ?', runId as string);
  assert.deepEqual({ ...stood[0] }, { state: 'needs_owner', needs: 'child' });
  const second = await d.asProcess();
  assert.equal(await d.settled(runId as string), 'succeeded', second.lines().slice(-10).join('\n'));
  assert.equal(asked, 2);

  // The owner ends what a bot was given, and its run with it.
  const { runId: gives } = await d.phone.send(thread, 'Have her watch them.');
  assert.equal(await d.settled(gives as string), 'succeeded', second.lines().slice(-10).join('\n'));
  let watched: TaskRecord | undefined;
  for (let i = 0; i < 200 && watched === undefined; i++) [watched] = await tasks('?state=claimed');
  assert.ok(watched);
  const stop = (id: string): Promise<JsonObject> => d.phone.change('POST', `/tasks/${id}/cancel`, {});
  const ended = (await stop(watched.id))['task'] as unknown as TaskRecord;
  assert.deepEqual([ended.id, ended.state], [watched.id, 'cancelled']);
  assert.deepEqual((await stop(watched.id))['task'], (await stop(watched.id))['task']);
  await assert.rejects(stop(crossed?.id ?? ''), /conflict/);
  await d.settled(watched.claimedBy ?? '');

  second.child.kill('SIGTERM');
  await second.ended;
  const runs = d.rows('SELECT bot, link, state FROM runs WHERE link IS NOT NULL ORDER BY created_at, id');
  assert.deepEqual(
    runs.map((r) => [r['bot'], r['link'], r['state']]),
    [
      ['ada', 'handoff', 'succeeded'],
      ['ada', 'consult', 'succeeded'],
      ['ada', 'handoff', 'cancelled'],
    ],
  );
  const answers = d.rows(
    "SELECT id FROM messages WHERE thread_id = ? AND blocks LIKE '%Ada answered:%'",
    thread,
  );
  assert.equal(answers.length, 1);
  assert.deepEqual(d.rows("SELECT id FROM reservations WHERE state = 'held'"), []);
});
