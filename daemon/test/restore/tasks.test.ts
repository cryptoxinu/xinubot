import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { newMac } from '../support/new-mac.ts';
import { insert } from '../support/seed-rows.ts';
import { onNewMac, pairAgain, rested, resume, usedDaemon } from '../support/used-daemon.ts';

const id = (kind: string, n: number): string => `${kind}_${String(n).padStart(26, '0')}`;
const HOUR = 3_600_000;

/**
 * As the set finds them: a task that a run works on, one whose run waits for the owner, and a part that goes on after its
 * talk has ended. None of these runs is one that this daemon really has at work.
 */
function seedTasks(d: WholeDaemon, talk: string): void {
  const now = Date.now();
  const none = JSON.stringify({ spaces: ['personal'], private: false, untrusted: false, privateSources: [] });
  const of = { bot: 'primary', space: 'personal' };
  const run = (n: number, thread: string, more: Record<string, string | number>) => ({
    ...{ id: id('run', n), root_id: id('run', n), thread_id: thread, ...of, source: 'bot', mode: 'ask' },
    ...{ attended: 0, model: 'main', lane: 'native', budget_micro: 1_000_000, spent_micro: 0 },
    ...{ generation: 1, created_at: now, ...more },
  });
  const thread = (n: number, title: string) => ({
    ...{ id: id('thr', n), ...of, title, session_no: 1, labels: none, taint_sources: '[]', created_at: now },
  });
  const work = { state: 'running', lease_owner: 'another', lease_until: now + HOUR };
  const waits = { state: 'needs_owner', needs: 'approval', wait_until: now + HOUR, waiting_since: now };
  insert(d.store, 'threads', [thread(1, 'At work'), thread(2, 'Waiting'), thread(3, 'A part')]);
  insert(d.store, 'runs', [
    run(1, talk, { state: 'succeeded', source: 'owner', attended: 1, ended_at: now }),
    run(2, id('thr', 1), { ...work, link: 'handoff', parent_id: id('run', 1), link_step: 'a' }),
    run(3, id('thr', 2), { ...waits, link: 'handoff', parent_id: id('run', 1), link_step: 'b' }),
    run(4, id('thr', 3), {
      ...{ ...work, link: 'spawn', parent_id: id('run', 1), root_id: id('run', 1), link_step: 'c' },
      ...{ answers: 'input', link_tools: '["memory"]', tier: 'background' },
    }),
  ]);
  insert(
    d.store,
    'tasks',
    [1, 2].map((n) => ({
      ...{ id: id('tsk', n), space: 'personal', title: `Task ${n}`, state: 'claimed', origin: 'agent' },
      ...{
        body: JSON.stringify({ v: 1, text: 'Do it.', attempts: 0, notes: [] }),
        labels: none,
        mode: 'ask',
      },
      ...{ spaces: '["personal"]', root_run_id: id('run', 1), from_bot: 'primary', to_bot: 'primary' },
      ...{ claimed_by: id('run', n + 1), lease_until: now + HOUR, thread_id: id('thr', n), created_at: now },
    })),
  );
}

test('restore.tasks: what bots had given each other is over after a restore, is told in one line each, and never begins again', async (t) => {
  let talk = '';
  const used = await usedDaemon(t, {
    before(d) {
      talk = String(d.rows('SELECT id FROM threads')[0]?.['id']);
      seedTasks(d, talk);
    },
  });
  const { disk, key, set } = used;
  const d = await onNewMac(t, newMac(t, { disk, key, set }), []);
  await assert.rejects(d.host.need('delegation'), /paused/);
  const check = (): void => {
    assert.deepEqual(
      d
        .rows('SELECT state, lease_until, body FROM tasks ORDER BY id')
        .map((r) => [
          r['state'],
          r['lease_until'],
          (JSON.parse(String(r['body'])) as { report?: { state: string } }).report?.state,
        ]),
      [
        ['cancelled', null, 'restore'],
        ['cancelled', null, 'restore'],
      ],
    );
    assert.deepEqual(
      d
        .rows('SELECT state, state_reason AS why FROM runs WHERE link IS NOT NULL ORDER BY id')
        .map((r) => ({ ...r })),
      [1, 2, 3].map(() => ({ state: 'failed', why: 'restore' })),
    );
    assert.deepEqual(
      d
        .rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'system' ORDER BY n", talk)
        .map((r) => (JSON.parse(String(r['blocks'])) as { text: string }[])[0]?.text),
      [1, 2].map((n) => `"Task ${n}", given to Chief of staff, has ended with the restore of a backup.`),
    );
    assert.deepEqual(d.rows("SELECT id FROM runs WHERE state IN ('queued', 'running', 'needs_owner')"), []);
  };
  check();
  const phone = await pairAgain(d, used.d.phone);
  await resume(phone);
  assert.equal(await d.host.need('delegation'), 'ready');
  await rested(Object.assign(d, { phone }));
  check();
  assert.equal(d.script.seen.length, 0, 'no model was asked');
});
