import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { spaceIndex } from '../../src/bots/space-index.ts';
import { starter, starters } from '../../src/bots/starters.ts';
import { PART_FIGURES, PREFIX_CAP, assemble } from '../../src/prompt/assemble.ts';
import { shippedTexts } from '../../src/prompt/built-in-sources.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { PREFIX_PARTS } from '../../src/prompt/types.ts';
import { TOOL_ORDER } from '../../src/tools/tool-order.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { skillText, skillsStart } from '../support/skills-start.ts';
import { fakeTool } from '../support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const load = (name: string): Turn => ({
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: { op: 'call', name: 'skill', operation: 'load', args: { name } },
      },
    },
    { stop: 'tool_calls' },
  ],
});
const calls = (d: WholeDaemon): JsonObject[] => d.server.calls().map((c) => JSON.parse(c.body) as JsonObject);
const lastCall = (d: WholeDaemon): JsonObject => calls(d).at(-1) ?? {};
const text = (v: unknown): string => JSON.stringify(v);
/** What a request begins with, without the marks of the cache, which move. */
const prefixOf = (c: JsonObject): string =>
  text([c['tools'], c['system']]).replaceAll(/,?"cache_control":\{[^}]*\}/g, '');
const newest = (c: JsonObject): string => text((c['messages'] as unknown[]).at(-1));

test('daemon.skills: a wish in the owner’s words finds a skill that ships, and what is new leaves the prefix alone', async (t) => {
  const d = await wholeDaemon(t, [
    load('inbox-clean-up'),
    says('Shall I archive these 12?'),
    says('Hello.'),
    says('Hello again.'),
    says('Hello.'),
    says('Hello.'),
  ]);
  assert.equal(await d.host.need('skills'), 'ready', d.lines.slice(-8).join(''));
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'can you tidy up my mailbox'), 'succeeded', d.lines.slice(-8).join(''));
  const [first, second] = calls(d);
  assert.ok(first !== undefined && second !== undefined);
  assert.match(text(first['system']), /inbox-clean-up: /);
  // Its line is in the index, and no guess stands beside the message.
  assert.doesNotMatch(newest(first), /Perhaps meant|load it before/);
  assert.match(newest(second), /qualifiedName.{1,10}builtin:inbox-clean-up/);
  const steps = d.rows("SELECT tool, operation, status FROM steps WHERE kind = 'tool'");
  assert.deepEqual(
    steps.map((s) => ({ ...s })),
    [{ tool: 'skill', operation: 'load', status: 'done' }],
  );

  // A skill that the owner keeps in the middle of a conversation.
  await d.phone.change('POST', '/bots/primary/files', {
    ...{ path: 'skills/award-fares/SKILL.md', text: skillText('award-fares', 'Finds award fares.') },
    baseCommit: '',
  });
  assert.equal(await d.ask(thread, 'hello'), 'succeeded', d.lines.slice(-8).join(''));
  const later = lastCall(d);
  assert.equal(prefixOf(later), prefixOf(first), 'the cache still fits');
  assert.match(newest(later), /New or changed: award-fares: Finds award fares\./);
  assert.equal(await d.ask(await d.thread(), 'hello'), 'succeeded');
  assert.match(text(lastCall(d)['system']), /award-fares: Finds award fares\./);
  assert.doesNotMatch(newest(lastCall(d)), /New or changed/);
  // The same bytes in another conversation, although one of them was used, and in what the provider is told to keep.
  const listed = lastCall(d);
  assert.equal(await d.ask(await d.thread(), 'hello'), 'succeeded');
  assert.equal(prefixOf(lastCall(d)), prefixOf(listed));
  const kept = (listed['system'] as { text: string; cache_control?: unknown }[]).find((s) =>
    s.text.includes('# Skills'),
  );
  assert.ok(kept?.cache_control !== undefined);

  const path = 'bots/primary/skills/award-fares/SKILL.md';
  const { commit } = await d.phone.call('GET', `/home/file?path=${encodeURIComponent(path)}`);
  await d.phone.change('POST', '/home/file', {
    ...{ path, baseCommit: commit ?? '' },
    text: skillText('award-fares', 'Finds award fares.', '', 'metadata:\n  xinu-enabled: "false"\n'),
  });
  assert.equal(await d.ask(await d.thread(), 'hello'), 'succeeded');
  assert.doesNotMatch(text(lastCall(d)['system']), /award-fares/);
  d.script.check();
});

for (const [what, broken] of [
  ['fails when it starts', { work: () => Promise.reject(new Error('it does not start')) }],
  ['is not there', { wire: () => undefined, work: () => Promise.resolve() }],
] as const)
  test(`daemon.skills_off: a question is answered when the module ${what}`, async (t) => {
    const d = await wholeDaemon(t, [says('Noon.')], {
      swap: (m) => (m.name === 'skills' ? { ...m, requires: [], ...broken } : m),
    });
    assert.equal(await d.ask(await d.thread(), 'when is lunch'), 'succeeded', d.lines.slice(-8).join(''));
  });

test('starter-prefix: each starter bot with the skills that ship is under the cap', async (t) => {
  const x = await skillsStart(t, { shipped: 'real' });
  for (const slug of starters())
    await x.made(`the-${slug}`, {
      ...{ spaces: ['work', 'personal'], recipe: starter(slug), name: `The ${slug}` },
    });
  const real = new Map(
    x
      .port('toolRegistry')
      .all()
      .map((tool) => [tool.name, tool]),
  );
  const core = TOOL_ORDER.map((name) => real.get(name) ?? fakeTool(name, { do: {} }));
  assert.ok(!core.some((tool) => tool.name.startsWith('skill')), 'no tool of this lane is in each request');
  for (const slug of starters()) {
    const skills = await x.library.index(`the-${slug}`, 'personal');
    const { prefix, over } = assemble({
      tools: { core, pinned: [] },
      texts: {
        ...{ ...shippedTexts(), profile: '', standing: '', connectors: '', skills },
        soul: x.text(`bots/the-${slug}/SOUL.md`) ?? '',
        memory: x.text(`bots/the-${slug}/memory/personal/MEMORY.md`) ?? '',
        spaceIndex: x.read((r) => spaceIndex(r, x.port('homeRepo'), x.port('roster'), 'personal')),
      },
    });
    const total = PREFIX_PARTS.reduce((n, k) => n + prefix.tokens[k], 0);
    assert.deepEqual([total <= PREFIX_CAP, over], [true, []], `${slug}: ${total}`);
    assert.ok(textTokens(`\n\n# Skills\n\n${skills}`) <= PART_FIGURES.skills);
    console.log(`${slug}: ${total} tokens with the skills`);
  }
});
