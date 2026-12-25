import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { spaceIndex } from '../../src/bots/space-index.ts';
import { starter, starters } from '../../src/bots/starters.ts';
import { PART_FIGURES, PREFIX_CAP, assemble } from '../../src/prompt/assemble.ts';
import { shippedTexts } from '../../src/prompt/built-in-sources.ts';
import { PREFIX_PARTS } from '../../src/prompt/types.ts';
import { TOOL_ORDER } from '../../src/tools/tool-order.ts';
import { sayMetric } from '../../../evals/src/say.ts';
import { botsStart } from '../support/bots-start.ts';
import { rest } from '../support/engine-start.ts';
import { fakeTool } from '../support/tool-start.ts';

test('prefix.starters: each starter bot is under the cap of a prefix', async (t) => {
  const b = await botsStart(t);
  for (const slug of starters())
    await b.made(`the-${slug}`, {
      ...{ spaces: ['work', 'personal'], recipe: starter(slug), name: `The ${slug}` },
    });
  const index = b.read((r) => spaceIndex(r, b.port('homeRepo'), b.port('roster'), 'personal'));
  const core = TOOL_ORDER.map((name) => fakeTool(name, { do: {} }));
  let most = 0;
  for (const slug of starters()) {
    const { prefix, over } = assemble({
      tools: { core, pinned: [] },
      texts: {
        ...{ ...shippedTexts(), profile: '', standing: '', skills: '', connectors: '' },
        soul: b.text(`bots/the-${slug}/SOUL.md`) ?? '',
        ...{ memory: b.text(`bots/the-${slug}/memory/work/MEMORY.md`) ?? '', spaceIndex: index },
      },
    });
    const total = PREFIX_PARTS.reduce((n, k) => n + prefix.tokens[k], 0);
    most = Math.max(most, total);
    assert.ok(total <= PREFIX_CAP, `${slug}: ${total}`);
    assert.deepEqual(over, [], `${slug}: ${JSON.stringify(PART_FIGURES)}`);
  }
  sayMetric(t, 'prefix.tokens', most, starters().length);
});

test('idle.ten_bots: an hour in which nobody asks for anything starts no run and no process', async (t) => {
  const b = await botsStart(t, (h) =>
    h.provide('presence', {
      active: () => [{ deviceId: 'dev', canApprove: true, since: 0 }],
      connected: () => true,
    }),
  );
  b.thread();
  for (let i = 0; i < 9; i++) await b.made(`bot-${i}`);
  const spawned: string[] = [];
  const real = { ...childProcess };
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork'] as const)
    (childProcess as unknown as Record<string, unknown>)[name] = () => {
      spawned.push(name);
      throw new Error('no process in this test');
    };
  syncBuiltinESMExports();
  t.after(() => {
    Object.assign(childProcess, real);
    syncBuiltinESMExports();
  });
  const count = (table: string): number =>
    Number(b.read((r) => r.prepare(`SELECT count(*) AS n FROM ${table}`).get([]))?.['n']);
  const [runs, commits] = [count('runs'), b.commits()];
  for (let i = 0; i < 60; i++) await b.clock.advance(60_000);
  await rest();
  assert.deepEqual([count('runs'), b.commits(), spawned], [runs, commits, []]);
  assert.equal(runs, 0);
  assert.deepEqual(b.proposals(), []);
});
