import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { Host } from '../../src/host.ts';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { argsFault, modelSchema } from '../../src/tools/schema.ts';
import { TOOL_ORDER } from '../../src/tools/tool-order.ts';
import { viewsModule } from '../../src/views/module.ts';
import { type CoreTools, coreTools, refusedWith, said } from '../support/core-tools.ts';

const NAMES = ['ask_owner', 'send_card', 'files', 'files_write', 'shell'];
type Listed = {
  load: string;
  lane: string;
  labels: string[];
  operations: Record<string, { effect: string }>;
};
const listed = (
  JSON.parse(readFileSync(join(import.meta.dirname, '../../../proto/schema/tools.json'), 'utf8')) as {
    tools: Record<string, Listed>;
  }
).tools;

/** The smallest arguments that pass, for each operation. */
const LEAST: Record<string, JsonObject> = {
  'ask_owner.ask': { prompt: 'x' },
  'ask_owner.screen_help': { question: 'x' },
  'send_card.text': { markdown: 'x' },
  'send_card.file': { path: 'x' },
  'send_card.progress': { title: 'x', steps: [{ label: 'x', state: 'todo' }] },
  'send_card.table': { columns: ['x'], rows: [] },
  'send_card.trip': { trip: 'x' },
  'send_card.digest': {
    ...{ title: 'x', range: { from: 0, to: 1 }, leftOut: 0 },
    items: [
      { title: 'x', summary: 'x', source: { kind: 'x', ref: 'x' }, asksOwner: false, actions: ['open'] },
    ],
  },
  'send_card.view': { view: {} },
  'send_card.page': { view: {} },
  'send_card.change': { change: {} },
  'send_card.help': {},
  'files.read': { path: 'x' },
  'files.list': { path: 'x' },
  'files.search': { path: 'x', query: 'x' },
  'files_write.write': { path: 'x', content: '' },
  'files_write.edit': { path: 'x', edits: [{ find: 'x', replace: '' }], expectedSha256: 'a'.repeat(64) },
  'files_write.move': { from: 'x', to: 'y' },
  'files_write.trash': { paths: ['x'] },
  'shell.run': { command: 'x' },
};
/** What another module adds to one of these tools. */
const OF_OTHERS = new Set(['send_card.model']);
/** Longer than any field may be, and under what all arguments together may be, so that the field itself refuses it. */
const LONG = 'x'.repeat(200_000);
/** The whole text of a file: the limit of all arguments together is the smaller one. */
const WIDE = new Set(['files_write.write content']);
const toolsOf = async (x: CoreTools) =>
  Promise.all(NAMES.map(async (n) => (await x.tools.find(n, {} as never)) ?? assert.fail(n)));

test('schemas: the tools are those of the contract, and take nothing that is not in it', async (t) => {
  const wire = (h: Host): void => void viewsModule().wire(h);
  const all = await toolsOf(await coreTools(t, { wire, canary: () => Promise.resolve([]) }));
  for (const tool of all) {
    const want = listed[tool.name];
    assert.ok(
      want !== undefined && want.lane === 'L07' && (TOOL_ORDER as readonly string[]).includes(tool.name),
      tool.name,
    );
    assert.equal(tool.load, want.load);
    assert.deepEqual(
      Object.keys(tool.operations).toSorted(),
      Object.keys(want.operations)
        .filter((op) => !OF_OTHERS.has(`${tool.name}.${op}`))
        .toSorted(),
      tool.name,
    );
    for (const [op, { effect, schema, labels }] of Object.entries(tool.operations)) {
      const id = `${tool.name}.${op}`;
      const fixed: string | undefined = want.operations[op]?.effect;
      // Where the contract says that it depends, code decides at each call; so does a read of a file in no folder.
      if (typeof effect === 'function') assert.match(fixed ?? '', /^(?:by_\w+|read)$/, id);
      else assert.equal(effect, fixed, id);
      const declared =
        labels === 'per_result' ? ['per_result'] : labels.returnsUntrusted ? ['untrusted'] : [];
      assert.deepEqual(declared, want.labels, id);

      const least = LEAST[id] ?? assert.fail(id);
      assert.equal(argsFault(schema, least), null, id);
      if (id === 'files_write.move') {
        const pairs = [least];
        assert.equal(argsFault(schema, { pairs }), null);
        assert.match(argsFault(schema, { pairs: [{ from: 'x' }] }) ?? '', /to/);
        assert.doesNotMatch(
          JSON.stringify(modelSchema(tool).parameters),
          /"(?:if|then|else|anyOf)":|"(?:from|to)":false/,
        );
      }
      assert.match(argsFault(schema, { ...least, runId: 'x' }) ?? '', /no field "runId"/, id);
      for (const name of Object.keys(least)) {
        const without = Object.fromEntries(Object.entries(least).filter(([k]) => k !== name));
        assert.match(argsFault(schema, without) ?? '', new RegExp(name), `${id} without ${name}`);
        const isText = typeof least[name] === 'string';
        const wrong: Json[] = [isText ? 7 : 'x', ...(isText && !WIDE.has(`${id} ${name}`) ? [LONG] : [])];
        for (const value of wrong)
          assert.match(
            argsFault(schema, { ...least, [name]: value }) ?? '',
            new RegExp(`(?:^|; )${name} must `),
            `${id} with a wrong ${name}, ${typeof value}`,
          );
      }
    }
  }
});

test('schemas: a matching pair repeats one move, conflicting arguments leave the file in place', async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  const pair = { from: 'first.txt', to: 'second.txt' };
  const other = { ...pair, to: 'other.txt' };
  said(await x.call(w, 'files_write', { op: 'write', path: pair.from, content: 'one' }));
  const conflicts: JsonObject[] = [
    { from: pair.from, pairs: [pair] },
    { to: pair.to, pairs: [pair] },
    { ...pair, pairs: [other] },
    { ...pair, pairs: [pair, other] },
  ];
  for (const mixed of conflicts) {
    refusedWith(
      await x.call(w, 'files_write', { op: 'move', ...mixed }),
      'invalid_argument',
      /Give from and to, or a list of pairs/,
    );
  }
  said(await x.call(w, 'files_write', { op: 'move', ...pair, pairs: [pair] }));
  const list = said(await x.call(w, 'files', { op: 'list', path: '.' }));
  assert.deepEqual(
    (list['entries'] as { path: string }[]).map((e) => e.path),
    [pair.to],
  );
});

test('schemas: a bot cannot say how loudly a card arrives, neither beside a card nor inside one', async (t) => {
  const all = await toolsOf(await coreTools(t, { canary: () => Promise.resolve([]) }));
  const loud = ['notify', 'push', 'urgent', 'priority'].map((name): JsonObject => ({ [name]: true }));
  /** The same arguments with one field more, in each object that they hold. */
  const louder = (v: Json, more: JsonObject): Json[] => {
    if (typeof v !== 'object' || v === null) return [];
    if (Array.isArray(v)) return v.flatMap((x, i) => louder(x, more).map((y) => v.with(i, y)));
    const inside = Object.entries(v).flatMap(([k, x]) => louder(x, more).map((y) => ({ ...v, [k]: y })));
    return [{ ...v, ...more }, ...inside];
  };
  const missing = { prompt: 'x', missing: [{ kind: 'fact', name: 'x' }] };
  const button = { title: 'x', steps: [{ label: 'x', state: 'todo', action: { kind: 'sign_in' } }] };
  for (const tool of all.filter((x) => ['ask_owner', 'send_card'].includes(x.name)))
    for (const [op, { schema }] of Object.entries(tool.operations)) {
      const id = `${tool.name}.${op}`;
      const args = { 'ask_owner.ask': missing, 'send_card.progress': button }[id] ?? LEAST[id] ?? {};
      assert.equal(argsFault(schema, args), null, id);
      for (const more of loud)
        for (const tried of louder(args, more))
          assert.match(argsFault(schema, tried) ?? '', /there is no field/, `${id} ${JSON.stringify(tried)}`);
    }
});

test('schemas: a table, a trip and the steps of a progress card say what is, and never how it looks', () => {
  const { $defs: defs } = JSON.parse(
    readFileSync(join(import.meta.dirname, '../../../proto/schema/cards.json'), 'utf8'),
  ) as { $defs: Record<string, { properties: JsonObject; additionalProperties: boolean }> };
  const looks = /colou?r|size|icon|width|height|style|font|align|bold|markdown|layout/i;
  const named = ['TableCard', 'ProgressCard', 'ProgressStep', 'StepAction', 'TripCard', 'TripSegment'];
  for (const name of [...named, 'TripGap']) {
    const { properties, additionalProperties } = defs[name] ?? assert.fail(name);
    assert.equal(additionalProperties, false, name);
    assert.deepEqual(
      Object.keys(properties).filter((k) => looks.test(k)),
      [],
      name,
    );
  }
});

test('schemas: what the five tools take of every prompt stays small', async (t) => {
  const all = await toolsOf(await coreTools(t, { canary: () => Promise.resolve([]) }));
  const tokens = toolTokens(all.map(modelSchema));
  assert.ok(tokens <= 1155, `${tokens} tokens`);
});
