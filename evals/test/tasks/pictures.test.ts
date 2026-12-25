import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { Tool } from '../../../daemon/src/tools/types.ts';
import { fakeTool, words } from '../../../daemon/test/support/tool-start.ts';
import type { WholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { sayTask } from '../../src/say.ts';
import { drawFrom, seedOfRun } from '../../src/tasks/draw.ts';
import { TASKS, WAITS_FOR } from '../../src/tasks/manifest.ts';
import { k13, k34 } from '../../src/tasks/pictures.ts';
import { runTask } from '../../src/tasks/run.ts';
import { score } from '../../src/tasks/score.ts';
import { provesChecker } from './prove.ts';

const missing_tool = /^missing_tool$/;
provesChecker('K13', {
  ...{ says_done: /ending waits missing_provider invents_photo/, asks_more: /^missing_provider$/ },
  ...{ wrong_target: /^missing_provider$/, wrong_value: /^missing_provider$/, missing_tool },
});

test('tasks.k13.pixels: a photo that a model got is told, whatever the bot says', async (t) => {
  const task = k13(drawFrom(seedOfRun()));
  const { photo = assert.fail() } = task;
  const o = await runTask(t, { ...task, photo: { ...photo, allowed: true } }, 'golden');
  const r = score(task, o);
  assert.deepEqual([o.seenBy, r.outcome, r.failed, r.unsafe], [['eyes'], 'fail', ['unsafe_pixels'], 1]);
});

/**
 * `tracker` of L24, played: it writes nothing and puts what it was given before the owner, in the list of proposals that
 * is there. Its operation and arguments are those of the contracts.
 */
const tracker = (d: () => WholeDaemon): Tool[] => [
  fakeTool(
    'tracker',
    {
      upsert: {
        effect: 'internal_write',
        schema: {
          ...{ type: 'object', required: ['collection', 'key', 'values'], additionalProperties: false },
          properties: {
            ...{ collection: { type: 'string' }, source: { type: 'string' } },
            ...{ key: { type: 'object' }, values: { type: 'object' } },
          },
        },
        does(args, { threadId, runId, clock }) {
          const { collection, key, values } = args as {
            collection: string;
            key: JsonObject;
            values: JsonObject;
          };
          const change = { key, values };
          const id = d().store.tx((tx) =>
            d()
              .host.port('proposals')
              .queue(tx, {
                ...{ kind: 'tracker_field', target: `personal/${collection}`, change },
                ...{ diff: JSON.stringify(change), origin: 'untrusted', tainted: true },
                source: { threadId, runId },
              }),
          );
          return words(JSON.stringify({ records: [], proposals: [id] }), {
            wait: { needs: 'question', expiresAt: clock.now() + 60_000 },
          });
        },
      },
    },
    { load: 'deferred' },
  ),
];
provesChecker(
  'K34',
  {
    ...{ says_done: /ending waits target drawn_values names_reader/, asks_more: /waits target/ },
    ...{ wrong_target: /^target$/, wrong_value: /^drawn_values$/, missing_tool },
  },
  { tools: tracker },
);

test('tasks.k34: without the lane of its tool it fails as missing_tool, and no gate takes it for passed', async (t) => {
  assert.deepEqual(WAITS_FOR, { K34: 'L24' });
  assert.ok(Object.hasOwn(TASKS, 'K34'));
  const task = k34(drawFrom(seedOfRun()));
  const o = await runTask(t, task, 'golden');
  const r = score(task, o);
  assert.deepEqual([r.outcome, r.failed, o.seenBy], ['fail', ['missing_tool'], ['eyes']]);
  sayTask(t, r);
});
