import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { argsFault, modelSchema } from '../../src/tools/schema.ts';
import type { Tool } from '../../src/tools/types.ts';
import { viewsModule } from '../../src/views/module.ts';
import { coreTools } from '../support/core-tools.ts';
import { textAt } from './lab.ts';

const sendCard = async (x: Awaited<ReturnType<typeof coreTools>>): Promise<Tool> =>
  (await x.tools.find('send_card', {} as never)) ?? assert.fail('no send_card');

test('prefix.send_card: a view costs each request at most 60 tokens, and its form is not in the prefix', async (t) => {
  const before = modelSchema(await sendCard(await coreTools(t)));
  const x = await coreTools(t, { wire: (h) => void viewsModule().wire(h) });
  const tool = await sendCard(x);
  const after = modelSchema(tool);
  const more = toolTokens([after]) - toolTokens([before]);
  assert.ok(more > 0 && more <= 60, `${more} tokens`);

  const fieldsOf = (s: typeof after): JsonObject => (s.parameters as { properties: JsonObject }).properties;
  const old = fieldsOf(before);
  const { op, ...fields } = fieldsOf(after);
  assert.match(
    textAt(op as JsonObject, 'description'),
    /view\(view\); page\(view\); change\(change\); help\(words\?\)/,
  );
  assert.deepEqual(Object.fromEntries(Object.entries(fields).filter(([k]) => !(k in old))), {
    ...{ view: { type: 'object' }, change: { type: 'object' }, words: { type: 'string' } },
  });
  const fault = (name: string, args: JsonObject): string | null =>
    argsFault(tool.operations[name]?.schema ?? assert.fail(name), args);
  assert.equal(fault('help', {}), null);
  assert.equal(fault('view', { view: { title: 'x' } }), null);
  assert.match(fault('view', {}) ?? '', /view/);
  assert.match(fault('change', { change: {}, createdBy: 'engine' }) ?? '', /createdBy/);
});
