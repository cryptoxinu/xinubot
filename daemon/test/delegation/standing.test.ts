import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spaceIndex } from '../../src/bots/space-index.ts';
import { starter, starters } from '../../src/bots/starters.ts';
import { PREFIX_CAP, assemble } from '../../src/prompt/assemble.ts';
import { shippedTexts } from '../../src/prompt/built-in-sources.ts';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { PREFIX_PARTS } from '../../src/prompt/types.ts';
import { consultBotTool } from '../../src/tools/consult-bot/index.ts';
import { modelSchema } from '../../src/tools/schema.ts';
import { spawnTaskTool } from '../../src/tools/spawn-task/index.ts';
import { taskTool } from '../../src/tools/task/index.ts';
import { TOOL_ORDER } from '../../src/tools/tool-order.ts';
import type { Tool } from '../../src/tools/types.ts';
import { botsStart } from '../support/bots-start.ts';
import { delegationLab, handoff } from '../support/delegation-lab.ts';
import { calls, says } from '../support/loop-lab.ts';
import { fakeTool } from '../support/tool-start.ts';

const breaks = { events: [{ error: { code: 'invalid_argument' as const } }] };
/** What the three tools of this lane may take together, on every request of every bot. */
const THREE = 650;

test('idle.open_tasks: an hour with tasks on the board asks no model and starts no run', async (t) => {
  const x = await delegationLab(t);
  // One that was given away and has failed twice, one that the bot wrote down for itself, and what a digest has found.
  x.plays('primary', handoff('research', { title: 'The market', body: 'Look at it.' }), says('Given.'));
  x.plays('research/task', breaks, breaks);
  await x.talk(x.chat(), 'Give it to research.');
  await x.quiet();
  x.plays(
    'primary',
    calls({ name: 'task', args: { op: 'create', title: 'Call the bank', body: 'On Monday.' } }),
    says('Noted.'),
  );
  const thread = x.chat();
  await x.talk(thread, 'Do not forget the bank.');
  for (const sink of x.sinks)
    await sink({ space: 'work', bot: 'primary', threadId: thread }, [
      { ref: `msg_${'0'.repeat(26)}`, by: 'bot', text: 'Send the figures', sourceId: thread },
    ]);
  await x.quiet();
  // Memory reads what was said after a quiet half hour. That is owed to the talk and not to the board.
  for (let i = 0; i < 60; i++) await x.wait(60_000);
  await x.quiet();
  assert.deepEqual(
    x.tasks().map((k) => k.state),
    ['open', 'open', 'open'],
  );

  const [asked, runs, spent] = [x.seen.length, x.runs().length, x.count('SELECT count(*) AS n FROM usage')];
  for (let i = 0; i < 60; i++) await x.wait(60_000);
  assert.deepEqual(
    [x.seen.length, x.runs().length, x.count('SELECT count(*) AS n FROM usage')],
    [asked, runs, spent],
  );
});

test('prefix.three_tools: with the tools as they ship each starter bot is under the cap', async (t) => {
  const three: Tool[] = [taskTool({} as never), consultBotTool({} as never), spawnTaskTool({} as never)];
  assert.ok(toolTokens(three.map(modelSchema)) <= THREE);
  const core = TOOL_ORDER.map((n) => three.find((x) => x.name === n) ?? fakeTool(n, { do: {} }));
  assert.equal(core.filter((c) => three.includes(c)).length, 3);
  const b = await botsStart(t);
  const index = b.read((r) => spaceIndex(r, b.port('homeRepo'), b.port('roster'), 'personal'));
  for (const slug of starters()) {
    await b.made(`the-${slug}`, {
      ...{ spaces: ['work', 'personal'], recipe: starter(slug), name: `The ${slug}` },
    });
    const { prefix, over } = assemble({
      tools: { core, pinned: [] },
      texts: {
        ...{ ...shippedTexts(), profile: '', standing: '', skills: '', connectors: '' },
        soul: b.text(`bots/the-${slug}/SOUL.md`) ?? '',
        ...{ memory: b.text(`bots/the-${slug}/memory/work/MEMORY.md`) ?? '', spaceIndex: index },
      },
    });
    assert.ok(PREFIX_PARTS.reduce((n, k) => n + prefix.tokens[k], 0) <= PREFIX_CAP, slug);
    assert.deepEqual(over, [], slug);
  }
});
