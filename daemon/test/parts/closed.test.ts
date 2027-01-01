import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { draftOfFiles } from '../../src/bots/file-proposals.ts';
import { automationWork } from '../../src/engine/registry.ts';
import { workRules } from '../../src/policy/registries.ts';
import { type Holds, accountHolds } from '../../src/scheduler/holds.ts';
import { owedAccountHolds, owedHolds, payHolds } from '../../src/scheduler/holds-owed.ts';
import type { PortMap } from '../../src/host.ts';
import { type SkillToolParts, skillTool } from '../../src/tools/skill/skill.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { engineStart, queueRun, rest } from '../support/engine-start.ts';
import { until } from '../support/model-lab.ts';
import { skillText } from '../support/skills-start.ts';
import { tempStore } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { says } from '../vault/catch-lab.ts';

// A protection is never what falls away with a part that is missing: whatever needs it stays shut (R-664).

const bot = () => says('Hello.');

/** The ports that judge, limit or lead out, by the part that has them. */
const GUARDS: readonly [part: string, port: keyof PortMap][] = [
  ['web', 'guardedDialer'],
  ['web', 'egressProxy'],
  ['web', 'refusedSearches'],
  ['web', 'reviewedSources'],
  ['core-tools', 'pathGuard'],
  ['core-tools', 'downloads'],
  ['core-shell', 'sandbox'],
  ['models', 'allowedChain'],
  ['connections', 'connections'],
];
test('parts.closed: a port that judges, limits or leads out is refused with its part, and never answered by nobody', async (t) => {
  for (const part of new Set(GUARDS.map(([name]) => name)))
    await t.test(part, async (t) => {
      const d = await wholeDaemon(t, bot, { missing: part });
      for (const [, port] of GUARDS.filter(([name]) => name === part))
        assert.throws(() => d.host.port(port), /Not available now/, port);
    });
});

test('parts.closed: nothing is purged while a part is missing that may keep some of it, and it is done at the next good start', async (t) => {
  const d = await wholeDaemon(t, bot, { missing: 'trackers' });
  const thread = await d.thread();
  await d.ask(thread, 'The quokka lives in Porto.');
  const refs = d.rows('SELECT id FROM messages WHERE thread_id = ?', thread).map((m) => String(m['id']));
  await assert.rejects(d.phone.call('GET', `/memory/search?places=1&refs=${refs.join(',')}`), {
    code: 'unsupported',
  });
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority }).catch(() => undefined);
  const done = (x: typeof d): number =>
    x.rows("SELECT 1 FROM memory_audit WHERE op IN ('purge_rows', 'purge_done')").length;
  assert.equal(done(d), 0, 'nobody says that all is gone');
  await d.stop();
  const next = await wholeDaemon(t, bot, {
    again: {
      ...{ root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
      mac: { memory: d.mac.memory, vault: d.mac.vault },
    },
  });
  await until('the purge', () => done(next) >= 2);
});

test('parts.closed: a proposal is taken over by the part that checks it, and waits while that is missing', async (t) => {
  const d = await wholeDaemon(t, bot, { missing: 'skills' });
  const id = d.store.tx((tx) =>
    d.host.port('proposals').queue(tx, {
      ...{ kind: 'skill', origin: 'agent', tainted: false, source: { bot: 'primary' } },
      ...draftOfFiles(tx, { home: d.host.port('homeRepo'), roster: d.host.port('roster') }, [
        { path: 'bots/primary/skills/packing/SKILL.md', text: skillText('packing') },
      ]),
    }),
  );
  await assert.rejects(d.phone.change('POST', `/proposals/${id}/resolve`, { decision: 'accept' }), {
    code: 'unsupported',
  });
  assert.equal(d.rows('SELECT state FROM proposals WHERE id = ?', id)[0]?.['state'], 'open');
});

test('parts.closed: the owner’s rules for a work hold without the part that learns them', async (t) => {
  const d = await wholeDaemon(t, bot, { missing: 'tasks' });
  assert.equal(d.host.optional('tasks'), null);
  assert.notEqual(workRules(), null);
  assert.equal(d.host.moduleOf('port', 'taskRules'), 'task-rules');
});

test('parts.closed: a task is not begun as an ordinary skill when nobody can bind its rules', async () => {
  const parts = {
    library: {
      resolve: () => Promise.resolve({ origin: 'bot', name: 'packing', declaredTools: [] }),
      materialise: () => assert.fail('its text was handed out'),
    },
    ...{ tasks: () => null, isTask: () => true },
  } as unknown as SkillToolParts;
  const ctx = {
    bot: 'primary',
    space: 'personal',
    runId: 'run_1',
    threadId: 'thr_1',
  } as unknown as ToolContext;
  await assert.rejects(skillTool(parts).run('load', { name: 'packing' }, ctx), /Not available now/);
});

test('parts.closed: a routine and a task that was handed on wait for the part that has them, and are not lost', async (t) => {
  const x = await engineStart(t);
  const routine = queueRun(x, { thread: x.thread(), automation: 'digest' });
  const handed = queueRun(x, { thread: x.thread(), source: 'bot' });
  x.tx((tx) => tx.prepare("UPDATE runs SET link = 'handoff' WHERE id = ?").run([handed]));
  for (let i = 0; i < 5; i++) {
    await x.clock.advance(60_000);
    await rest();
  }
  assert.deepEqual([x.run(routine).state, x.run(handed).state], ['queued', 'queued']);
  assert.deepEqual(
    x.store.readTx((r) => automationWork(r, x.run(routine)))?.tools,
    [],
    'what it may do is not known, so it may do nothing',
  );
});

test('parts.closed: what would hold or free a routine without the scheduler counts before the first one begins again', (t) => {
  const s = tempStore(t);
  const did: unknown[] = [];
  const holds: Holds = {
    add: (_t, on, cause) => void did.push(['add', on, cause]),
    end: (_t, on, cause) => void did.push(['end', on, cause]),
    nameOf: () => null,
    tell: () => null,
  };
  s.store.tx((tx) => {
    owedHolds(s.clock).add(tx, { bot: 'ada', slug: 'news' }, 'device');
    owedAccountHolds(s.clock).hold(tx, 'acc_1');
    owedAccountHolds(s.clock).release(tx, 'acc_1');
  });
  s.reopen();
  s.store.tx((tx) => payHolds(tx, holds));
  s.store.tx((tx) => payHolds(tx, holds));
  const owed = [...did];
  did.length = 0;
  s.store.tx((tx) => {
    holds.add(tx, { bot: 'ada', slug: 'news' }, 'device');
    accountHolds(holds).hold(tx, 'acc_1');
    accountHolds(holds).release(tx, 'acc_1');
  });
  assert.deepEqual(owed, did, 'the same, in the same order, and once');
});
