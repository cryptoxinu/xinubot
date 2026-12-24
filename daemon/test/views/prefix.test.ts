import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JSONSchema } from '../../src/models/types.ts';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { argsFault, modelSchema } from '../../src/tools/schema.ts';
import type { Tool } from '../../src/tools/types.ts';
import { SEND_CARD_LINE, viewOperations } from '../../src/views/operations.ts';

/** Nothing here runs an operation, so nothing here may reach a host. */
const none = (): never => assert.fail('the schema alone needs no host');
const added = viewOperations({ host: none, rows: none, guide: '' });

const file: JSONSchema = {
  type: 'object',
  properties: { path: { type: 'string' }, name: { type: 'string' } },
  required: ['path'],
  additionalProperties: false,
};
const labels = { readsPrivate: false, returnsUntrusted: false };

function sendCard(more: Record<string, { schema: JSONSchema }>, line = ''): Tool {
  const all = Object.entries({ file: { schema: file }, ...more });
  return {
    name: 'send_card',
    description: `Show a card in this conversation: a file you made and so on.${line}`,
    load: 'always',
    operations: Object.fromEntries(
      all.map(([op, { schema }]) => [op, { schema, effect: 'internal_write', labels }]),
    ),
    run: none,
    facts: none,
    summary: none,
  };
}

test('prefix.send_card: four operations and one sentence cost each request at most 60 tokens', () => {
  const before = toolTokens([modelSchema(sendCard({}))]);
  const after = toolTokens([modelSchema(sendCard(added, ` ${SEND_CARD_LINE}`))]);
  assert.ok(after - before <= 60, `${after - before} tokens`);
});

test('prefix.send_card: the form of a view is not in the prefix, and what is there is held to', () => {
  const { parameters } = modelSchema(sendCard(added));
  const { op, ...fields } = (parameters as { properties: Record<string, { description?: string }> })
    .properties;
  assert.equal(op?.description, 'file(path, name?); view(view); page(view); change(change); help(words?)');
  assert.deepEqual(fields, {
    ...{ path: { type: 'string' }, name: { type: 'string' } },
    ...{ view: { type: 'object' }, change: { type: 'object' }, words: { type: 'string' } },
  });
  assert.equal(argsFault(added.help.schema, {}), null);
  assert.equal(argsFault(added.view.schema, { view: { title: 'x' } }), null);
  assert.match(argsFault(added.view.schema, {}) ?? '', /view/);
  assert.match(argsFault(added.change.schema, { change: {}, createdBy: 'engine' }) ?? '', /createdBy/);
});
