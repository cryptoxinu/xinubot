import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { JsonObject, ProposedTask } from '@xinu/proto';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const TEXT = '---\nname: trips\ndescription: Plans my trips.\n---\nBy train.\nAsk before you book.\n';
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const PROPOSES: Turn = {
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: {
          ...{ op: 'call', name: 'skill_admin', operation: 'propose' },
          args: {
            ...{ change: 'create', scope: 'bot', name: 'trips', reason: 'You asked for it three times' },
            files: [{ path: 'SKILL.md', content: TEXT }],
            example: { input: 'to Bern on Friday', expected: 'two trains and a question' },
          },
        },
      },
    },
    { stop: 'tool_calls' },
  ],
};
const PATH = 'bots/primary/skills/trips/SKILL.md';
const inForce = async (d: WholeDaemon): Promise<string | null> =>
  await d.phone.call('GET', `/home/file?path=${encodeURIComponent(PATH)}`).then(
    (f) => f['text'] as string,
    () => null,
  );
const waiting = async (d: WholeDaemon): Promise<JsonObject[]> =>
  (await d.phone.call('GET', '/proposals?state=open'))['proposals'] as JsonObject[];

async function proposed(d: WholeDaemon): Promise<string> {
  assert.equal(await d.host.need('skills'), 'ready', d.lines.slice(-8).join(''));
  assert.equal(
    await d.ask(await d.thread(), 'Remember how I like it.'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  const [one, ...more] = await waiting(d);
  assert.ok(one !== undefined && more.length === 0);
  return one['id'] as string;
}

test('daemon.proposals: a bot asks, the owner taps on the phone, and the next chat has it', async (t) => {
  const d = await wholeDaemon(t, [PROPOSES, says('I have asked you.'), says('By train, then.')]);
  const id = await proposed(d);
  assert.equal(await inForce(d), null, 'nothing before the tap');
  await d.phone.sync();
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'proposal'");
  const { task } = JSON.parse(String(card?.['body'])) as { task: ProposedTask };
  assert.deepEqual([task.title, task.becomes], ['Trips', 'new']);
  assert.deepEqual(
    task.text.map((l) => l.text).filter((x) => x !== ''),
    ['Plans my trips.', 'By train.', 'Ask before you book.'],
  );

  await d.phone.change('POST', `/proposals/${id}/resolve`, { decision: 'accept' });
  assert.match((await inForce(d)) ?? '', /Ask before you book\./);
  assert.deepEqual(await waiting(d), []);
  assert.equal(await d.ask(await d.thread(), 'Plan my trips for May.'), 'succeeded');
  assert.match(
    JSON.stringify(d.server.calls().at(-1)),
    /Plans my trips\./,
    'it is known from the next chat on',
  );
  d.script.check();
});

test('daemon.proposals_killed: a kill while it is written leaves all of it or none, and one tap is one change', async (t) => {
  for (const point of ['home_objects', 'home_recorded', 'home_files'])
    await t.test(point, async (t) => {
      const d = await wholeDaemon(t, [PROPOSES, says('I have asked you.')]);
      const id = await proposed(d);
      d.phone.drop();
      const clientOpId = randomUUID();
      const tap = (): Promise<JsonObject> =>
        d.phone.call('POST', `/proposals/${id}/resolve`, { clientOpId, decision: 'accept' });
      const first = await d.asProcess({ XINU_FAULT: `${point}:1` });
      await tap().catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });

      d.phone.drop();
      const second = await d.asProcess();
      // The phone has had no answer, so it sends the same tap again.
      await tap();
      assert.match((await inForce(d)) ?? '', /By train\.\nAsk before you book\.\n$/);
      assert.deepEqual(await waiting(d), []);
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      const [p] = d.rows('SELECT state FROM proposals WHERE id = ?', id);
      assert.equal(p?.['state'], 'accepted');
      const made = d.rows('SELECT change_id FROM home_changes WHERE proposal_id = ?', id);
      assert.equal(made.length, 1, 'one change');
    });
});
