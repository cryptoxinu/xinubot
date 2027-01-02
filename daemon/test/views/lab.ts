import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject, View } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { sendCardTool } from '../../src/tools/cards/send-card.ts';
import type { Tool, ToolResult } from '../../src/tools/types.ts';
import { viewsModule } from '../../src/views/module.ts';
import { type LoopTest, calls, loopLab } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

/** The tool that ships, which tells the test what it answers. */
function sendCard(told: (r: ToolResult) => void): Tool {
  const tool = sendCardTool();
  return {
    ...tool,
    async run(op, args, ctx) {
      const result = await tool.run(op, args, ctx);
      told(result);
      return result;
    },
  };
}

/** The text at a name of an answer. */
export function textAt(facts: JsonObject | undefined, name: string): string {
  const v = facts?.[name];
  return typeof v === 'string' ? v : assert.fail(`no text at ${name}`);
}

/** A turn that sends a card. */
export const sends = (op: string, args: JsonObject): Turn =>
  calls({ name: 'send_card', args: { op, ...args } });

export interface ViewLab {
  x: LoopTest;
  thread: string;
  /** What the bot got for each call, oldest first: the facts, and the sentence after them. */
  results: { isError: boolean; facts: JsonObject; more: string }[];
  views(): { id: string; rev: number; card_id: string; body: View; origin: string }[];
  get(id: string, rev?: number): Promise<JsonObject & { view: View }>;
  tap(id: string, body: JsonObject): Promise<JsonObject>;
  rows(sql: string, ...params: (string | number)[]): Record<string, unknown>[];
}

/** The real store, engine, loop and module of the views, and a bot that says what the turns say. */
export async function viewLab(
  t: TestContext,
  turns: Turn[],
  tools: Tool[] = [],
  more: DaemonModule[] = [],
): Promise<ViewLab> {
  const results: ViewLab['results'] = [];
  const told = ({ content, isError = false }: ToolResult): void => {
    const [facts = '', more = ''] = content.flatMap((b) => (b.type === 'text' ? [b.text] : []));
    results.push({ isError, facts: facts.startsWith('{') ? (JSON.parse(facts) as JsonObject) : {}, more });
  };
  const x = await loopLab(t, turns, {
    ...{ modules: [viewsModule(), ...more], tools },
    // Every module has registered its cards by then.
    extend: (h) => h.extend('toolRegistry', (r) => r.register(sendCard(told))),
  });
  for (const op of ['view', 'page', 'change', 'help']) x.policy.allow(`send_card.${op}`);
  const thread = x.thread();
  const rows: ViewLab['rows'] = (sql, ...params) =>
    x.store.readTx((r) =>
      r
        .prepare(sql)
        .all(params)
        .map((row) => ({ ...row })),
    );
  let n = 0;
  return {
    ...{ x, thread, rows, results },
    views: () =>
      rows('SELECT id, rev, card_id, body, origin FROM views ORDER BY id').map(
        (r) => ({ ...r, body: JSON.parse(String(r['body'])) as View }) as never,
      ),
    get: (id, rev) =>
      x.route('GET /views/{id}', { id }, {}, { query: rev === undefined ? {} : { rev } }) as Promise<never>,
    async tap(id, body) {
      const answer = await x.route('POST /views/{id}/act', { id }, { clientOpId: `tap-${++n}`, ...body });
      if (answer['messageId'] !== undefined) x.e.notify(thread);
      return answer;
    },
  };
}

/** The id and the revision of the one view that is there. */
export function only(lab: ViewLab): { id: string; rev: number } {
  const [v, ...more] = lab.views();
  assert.ok(v !== undefined && more.length === 0, 'one view');
  return { id: v.id, rev: v.rev };
}
