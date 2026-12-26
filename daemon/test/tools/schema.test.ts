import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { argsFault, modelSchema, withoutProse } from '../../src/tools/schema.ts';
import { TOOL_ORDER, inOrder } from '../../src/tools/tool-order.ts';
import { fakeTool } from '../support/tool-start.ts';

const text = { type: 'string' };

test('schema.for_model: one function with every field, and only the operations a model may name', () => {
  const tool = fakeTool('notes', {
    list: { schema: { type: 'object', properties: { limit: { type: 'integer' } } } },
    add: { schema: { type: 'object', properties: { text, limit: { type: 'integer' } }, required: ['text'] } },
    send: { engineOnly: true },
  });
  const { parameters } = modelSchema(tool);
  assert.deepEqual(parameters, {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['list', 'add'], description: 'list(limit?); add(text, limit?)' },
      limit: { type: 'integer' },
      text,
    },
    required: ['op'],
    additionalProperties: false,
  });
});

test('schema.brief: limits are left to the check, and what is inside a field stands in one line', () => {
  const step = {
    type: 'object',
    properties: { label: { ...text, maxLength: 9 }, state: { ...text, enum: ['todo', 'done'] }, note: text },
    required: ['label', 'state'],
    additionalProperties: false,
  };
  const steps = { type: 'array', maxItems: 3, items: step };
  const schema = {
    type: 'object',
    properties: { steps, of: { ...text, enum: ['a', 'b'] } },
    required: ['steps'],
  };
  const { properties } = modelSchema(fakeTool('x', { show: { schema } })).parameters;
  assert.deepEqual(properties, {
    op: {
      ...{ type: 'string', enum: ['show'] },
      description: 'show(steps[{label, state: todo|done, note?}], of?)',
    },
    steps: { type: 'array', items: { type: 'object' } },
    of: { type: 'string', enum: ['a', 'b'] },
  });
  assert.match(argsFault(schema, { steps: [{ label: 'far too long', state: 'todo' }] }) ?? '', /more than 9/);
});

test('schema.two_shapes: a field that two operations give another shape takes either', () => {
  const field = (v: Json): JsonObject => ({ type: 'object', properties: { at: v } });
  const tool = fakeTool('x', {
    a: { schema: field({ type: 'integer' }) },
    b: { schema: field(text) },
  });
  const { properties } = modelSchema(tool).parameters as { properties: Record<string, Json> };
  assert.deepEqual(properties['at'], { anyOf: [{ type: 'integer' }, text] });
});

test('schema.without_prose: names stay, words go, also under a field that is called like a keyword', () => {
  assert.deepEqual(
    withoutProse({
      ...{ type: 'object', title: 'T', description: 'D', $comment: 'C' },
      properties: {
        description: { type: 'string', description: 'canary' },
        title: { type: 'array', items: { type: 'string', examples: ['canary'], default: 'canary' } },
      },
      required: ['title'],
    }),
    {
      type: 'object',
      properties: { description: { type: 'string' }, title: { type: 'array', items: { type: 'string' } } },
      required: ['title'],
    },
  );
});

test('schema.args: what is missing, extra or of another type is named, and an open object is closed', () => {
  const schema = { type: 'object', properties: { n: { type: 'integer', maximum: 3 } }, required: ['n'] };
  assert.equal(argsFault(schema, { n: 2 }), null);
  assert.match(argsFault(schema, {}) ?? '', /required property 'n'/);
  assert.match(argsFault(schema, { n: 'x' }) ?? '', /^n must be integer/);
  assert.match(argsFault(schema, { n: 1, more: 'secret words' }) ?? '', /no field "more"$/);
  for (const v of ['{}', null, [1], 3]) assert.match(argsFault(schema, v) ?? '', /must be an object/);
  assert.match(argsFault({ type: 'nonsense' }, {}) ?? '', /cannot be read/);
});

test('order.tools: the core list first, then the others by name', () => {
  const given = ['zebra', 'tool_call', 'apple', 'files'].map((name) => ({ name }));
  assert.deepEqual(
    inOrder(given).map((x) => x.name),
    ['files', 'tool_call', 'apple', 'zebra'],
  );
  assert.equal(TOOL_ORDER.length, 16);
});
