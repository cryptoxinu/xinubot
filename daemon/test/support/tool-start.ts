import assert from 'node:assert/strict';
import { specOf } from '../../src/engine/registry.ts';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Executor } from '../../src/tools/executor.ts';
import type { StoredCall } from '../../src/tools/stored.ts';
import { readJson } from '../../src/tools/stored.ts';
import type { ThreadLabels } from '../../src/tools/labels.ts';
import type { Tools } from '../../src/tools/registry.ts';
import type { ActionFacts, Called, Operation, Tool, ToolContext, ToolResult } from '../../src/tools/types.ts';
import { wireTools } from '../../src/tools/wire.ts';
import type { RunContext } from '../../src/engine/types.ts';
import type { BlobStore } from '../../src/store/index.ts';
import { type EngineTest, engineStart } from './engine-start.ts';
import { FakePolicy } from './fake-policy.ts';
import { fakeModule } from './fake-start.ts';

export const words = (text: string, more: Partial<ToolResult> = {}): ToolResult => ({
  ...{ content: [{ type: 'text', text }], origin: 'system' },
  ...more,
});
/** The text of a result, put together. */
export const textIn = (r: Pick<ToolResult, 'content'>): string =>
  r.content.map((b) => (b.type === 'text' ? b.text : `<${b.type}>`)).join('\n');

export interface Ran {
  op: string;
  args: Json;
  ctx: ToolContext;
}
export interface FakeTool extends Tool {
  /** What reached `run`. */
  ran: Ran[];
}
type FakeOperation = Partial<Operation> & {
  does?: (args: JsonObject, ctx: ToolContext) => ToolResult | Promise<ToolResult>;
};

const withoutDoes = (o: FakeOperation): Partial<Operation> => {
  const kept = { ...o };
  delete kept.does;
  return kept;
};

export const factsOf = (o: Partial<ActionFacts> = {}): ActionFacts => ({
  ...{ subject: null, risks: [], target: {}, account: null, machine: 'host' },
  payload: new TextEncoder().encode('{}'),
  ...o,
});

/**
 * Makes an operation of a tool of the test a send, with the keys that the engine works out for one. No tool that ships can
 * be one that a model calls: a send belongs to the lane of its channel, which registers it by itself.
 */
export function asSend(tool: string, operation: string): void {
  Object.assign(specOf(tool, operation), { send: true });
}

/** A tool that notes each call and answers what a test says; each operation takes a `text`. */
export function fakeTool(
  name: string,
  operations: Record<string, FakeOperation>,
  more: Partial<Tool> = {},
): FakeTool {
  const ran: Ran[] = [];
  return {
    ...{ name, description: `The tool ${name}.`, load: 'always', ran },
    operations: Object.fromEntries(
      Object.entries(operations).map(([op, given]) => [
        op,
        {
          schema: {
            type: 'object',
            properties: { text: { type: 'string', maxLength: 400_000 }, n: { type: 'integer' } },
            additionalProperties: false,
          },
          ...{ effect: 'read', labels: { readsPrivate: false, returnsUntrusted: false } },
          ...withoutDoes(given),
        } satisfies Operation,
      ]),
    ),
    async run(op, args, ctx) {
      ran.push({ op, args: args as Json, ctx });
      return (await operations[op]?.does?.(args as JsonObject, ctx)) ?? words(`${name}.${op} did it`);
    },
    facts: (_, args) => Promise.resolve(factsOf({ payload: new TextEncoder().encode(JSON.stringify(args)) })),
    ...more,
  };
}

export interface ToolTest extends EngineTest {
  policy: FakePolicy;
  tools: Tools;
  labels: ThreadLabels;
  executor: Executor;
  blobs: BlobStore;
  call(ctx: RunContext, name: string, args: unknown, id?: string): Promise<Called>;
  steps(
    runId: string,
  ): { id: string; tool: string; operation: string; status: string; labels: Labels; blob: string | null }[];
  stored(blob: string): Promise<StoredCall>;
}

/** The real engine and executor, with tools and a policy of the test. */
export async function toolStart(
  t: TestContext,
  tools: Tool[],
  o: { more?: Parameters<typeof engineStart>[1] } = {},
): Promise<ToolTest> {
  const got: Partial<ToolTest> = {};
  let x: EngineTest | null = null;
  const policy = new FakePolicy(() => {
    assert.ok(x !== null);
    return x.gate;
  });
  const module = fakeModule('tools-under-test', {
    core: true,
    wire(h) {
      h.provide('policy', policy);
      Object.assign(got, wireTools(h));
      for (const tool of tools) got.tools?.register(tool);
    },
  });
  x = await engineStart(t, { ...o.more, more: [module, ...(o.more?.more ?? [])] });
  const test = x as ToolTest;
  test.policy = policy;
  for (const k of ['tools', 'labels', 'executor'] as const)
    Object.defineProperty(test, k, { get: () => got[k] });
  Object.defineProperty(test, 'blobs', { get: () => x.f.host?.port('blobs') });
  let n = 0;
  test.call = (ctx, name, args, id = `call_${++n}`) => test.executor.call({ id, name, args }, ctx);
  test.steps = (runId) =>
    test.store.readTx((r) =>
      r
        .prepare("SELECT * FROM steps WHERE run_id = ? AND kind = 'tool' ORDER BY n")
        .all([runId])
        .map((s) => ({
          ...{ id: String(s['id']), tool: String(s['tool']), operation: String(s['operation']) },
          ...{ status: String(s['status']), labels: JSON.parse(String(s['labels'])) as Labels },
          blob: s['result_blob'] as string | null,
        })),
    );
  test.stored = (blob) => readJson<StoredCall>(test.blobs, blob);
  return test;
}
