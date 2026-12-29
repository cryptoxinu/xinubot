import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { rowOf } from '../../src/connections/rows.ts';
import type { Account } from '../../src/connections/types.ts';
import { type SlackPort, slackModule } from '../../src/connectors/slack/module.ts';
import type { RunContext } from '../../src/engine/types.ts';
import { stateAccount } from '../../src/scheduler/occurrences.ts';
import type { GateOutput } from '../../src/scheduler/registries.ts';
import { registerFacts } from '../../src/policy/registries.ts';
import { slackConversationKey, slackStartsKey } from '../../src/policy/slack-items.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import type { Called } from '../../src/tools/types.ts';
import { wireTools } from '../../src/tools/wire.ts';
import { type ConnectionsTest, type SignInOptions, connectionsStart } from './connections-start.ts';
import { sam } from './fake-auth/profiles.ts';
import type { Person } from './fake-auth/server.ts';
import { FakeSlack, acorn } from './fake-slack/index.ts';
import { hostOfFiles, oneDisk } from './mac-disk.ts';
import type { Refused } from './mail-start.ts';
import { inTime } from './mcp-start.ts';

export { factsOf, textOf } from './mail-start.ts';

export interface SlackTest extends ConnectionsTest {
  there: FakeSlack;
  readonly slackPort: SlackPort;
  refusedSearches: Refused[];
  /** Signs this person in to Slack, in the space `work` unless it is said, and gives the id of the account. */
  link(o?: SignInOptions & { as?: Person }): Promise<string>;
  /** The owner has signed what bots may do in this conversation, or that new messages start work, or not any more. */
  may(id: string, of: 'starts_work' | { in: string }, value: Json): void;
  account(id: string): Account;
  tool(w: { ctx: RunContext }, op: string, args: JsonObject): Promise<Called>;
  /** The same in a run of its own. */
  alone(op: string, args: JsonObject): Promise<Called>;
  soon<T>(call: Promise<T>): Promise<T>;
}

/** A made-up workspace, read by the real module through real Connections, policy, tools and store. */
export async function slackStart(t: TestContext): Promise<SlackTest> {
  let got!: ReturnType<typeof wireTools>;
  const refusedSearches: Refused[] = [];
  const c = await connectionsStart(t, {
    slack: 'ships',
    more(h) {
      got = wireTools(h);
      // The writer of drafts is not here, and says this of what it sends.
      registerFacts('draft_message', '*', []);
      h.provide('refusedSearches', {
        refuse: (runId, account, query, reason) =>
          void refusedSearches.push({ runId, account, query, reason }),
      });
    },
    beside: ({ root }, web) => [
      coreToolsModule({
        ...{ folder: root, toTrash: () => Promise.resolve(), volumes: oneDisk(), helper: hostOfFiles() },
      }),
      slackModule({ ca: web.ca }),
    ],
  });
  let [calls, signed] = [0, 0];
  const there = new FakeSlack(c.web, c.auth.slack, () => c.clock.now());
  there.isStrict = true;
  acorn(there, sam);
  await c.f.host?.need('slack');
  const x: SlackTest = Object.assign(c, {
    ...{ there, refusedSearches, slackPort: c.port('slack') },
    async link({ as = sam, ...o }: SignInOptions & { as?: Person } = {}) {
      const { id } = await inTime(
        c,
        c.connect('slack', c.auth.slack, as, { space: 'work', keep: true, ...o }),
      );
      return id;
    },
    may(id: string, of: 'starts_work' | { in: string }, value: Json) {
      const key = of === 'starts_work' ? slackStartsKey(id) : slackConversationKey(id, of.in);
      c.item('thing_setting', key, value);
      c.tx((tx) =>
        tx.prepare('UPDATE policy_items SET id = ? WHERE key = ?').run([`prp_test_${++signed}`, key]),
      );
    },
    account: (id: string) => c.read((r) => rowOf(r, id)),
    tool: (w: { ctx: RunContext }, operation: string, args: JsonObject) =>
      inTime(
        c,
        got.executor.call(
          { id: `call_${++calls}`, name: 'tool_call', args: { op: 'call', name: 'slack', operation, args } },
          w.ctx,
        ),
      ),
    async alone(operation: string, args: JsonObject) {
      const w = await x.atWork();
      const called = await x.tool(w, operation, args);
      await w.end();
      return called;
    },
    soon: <T>(call: Promise<T>) => inTime(c, call),
  });
  return x;
}
/** The messages of an answer, with the words of each that stand in its own block. */
export function messagesOf(c: Called): (JsonObject & { text: string })[] {
  const [first] = c.content;
  assert.ok(first?.type === 'text' && c.isError !== true, JSON.stringify(c.content));
  const { messages } = JSON.parse(first.text) as { messages: JsonObject[] };
  return messages.map((m) => {
    const block = c.content[Number(m['textBlock'])];
    assert.equal(block?.type, 'text');
    const lines = block?.type === 'text' ? block.text.split('\n') : [];
    return { ...m, text: lines.slice(1, -1).join('\n') };
  });
}

/** An automation of this space whose check is `slack.unread`. */
export function putDigestAutomation(x: SlackTest, slug = 'missed', space = 'work'): void {
  x.tx((t) =>
    t
      .prepare(
        `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, unread_count,
           failure_count, budget_hits, holds, space, per_run_micro, per_day_micro, created_at)
         VALUES ('primary', ?, '', 1, 1, 'normal', 'user', 0, 0, 0, '[]', ?, 0, 0, ?)`,
      )
      .run([slug, space, x.clock.now()]),
  );
}
/** A run that this check has woken, with what it found kept for it as the scheduler keeps it. */
export function runWith(x: SlackTest, state: Json | undefined, forRun?: Json): string {
  const occurrence = x.newId('occ');
  const run = x.child(x.say(x.thread(), 'Go on'));
  x.tx((t) => {
    t.prepare(
      `INSERT INTO occurrences (id, bot, automation, trigger_key, due_at, state, created_at)
       VALUES (?, 'primary', 'missed', ?, 0, 'running', 0)`,
    ).run([occurrence, occurrence]);
    t.prepare('UPDATE runs SET occurrence_id = ? WHERE id = ?').run([occurrence, run]);
    // As the scheduler keeps it until the run has ended well.
    const keep = t.prepare(
      'INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, 0)',
    );
    const at = stateAccount({ bot: 'primary', slug: 'missed' });
    keep.run([at, `pending:${occurrence}`, JSON.stringify(state)]);
    if (forRun !== undefined) keep.run([at, `for_run:${occurrence}`, JSON.stringify(forRun)]);
  });
  return run;
}
/** One look of the check before a run, and what it would keep. */
export async function unread(
  x: SlackTest,
  account: string,
  state: Json = null,
  more: JsonObject = {},
): Promise<GateOutput> {
  return x.soon(
    x.slackPort.unread.gate(
      {
        ...{ v: 1, bot: 'primary', automation: 'missed', occurrenceId: 'occ_1' },
        ...{ dueAt: x.clock.now(), now: x.clock.now(), state, events: [] },
      },
      { account, ...more },
    ),
  );
}
