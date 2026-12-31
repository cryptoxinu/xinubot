import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { ApprovalDecision, ConnectionView, JsonObject, Labels } from '@xinu/proto';
import type { Action, RunContext } from '../../src/engine/types.ts';
import type { Host } from '../../src/host.ts';
import type { McpHub } from '../../src/mcp/hub.ts';
import { mcpModule } from '../../src/mcp/module.ts';
import { type Server, allServers, serverById } from '../../src/mcp/rows.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import { refOf } from '../../src/tools/outcome.ts';
import { coreShellModule } from '../../src/tools/shell/module.ts';
import type { Called } from '../../src/tools/types.ts';
import { wireTools } from '../../src/tools/wire.ts';
import type { FakeServer } from '../fakes/mcp-server.ts';
import { type ConnectionsTest, connectionsStart } from './connections-start.ts';
import type { AtWork } from './engine-start.ts';
import { folderAdder } from './folders.ts';
import { hostOfFiles, oneDisk } from './mac-disk.ts';
import { confirm, stage } from './policy-changes.ts';
import { NO_LABELS } from './temp-store.ts';
import { until } from './model-lab.ts';

export interface Item extends JsonObject {
  kind: string;
  key: string;
  value: JsonObject;
}
export interface Sheet {
  pendingId: string;
  diff: string;
  diffDigest: string;
  policyVersion: number;
  items: Item[];
}
export interface McpTest extends ConnectionsTest {
  readonly hub: McpHub;
  /** Until everything that a change has begun is over. */
  rest(): Promise<void>;
  /** Until no row of a server is left. */
  gone(): Promise<void>;
  /** "Add by address", with this configuration of one server. */
  put(
    config: JsonObject,
    o?: { name?: string; more?: JsonObject; folder?: JsonObject },
  ): Promise<ConnectionView>;
  mcp(id: string): Server;
  /** What waits for the signature of the owner about this account, or null. */
  sheet(id: string): Promise<Sheet | null>;
  /** The owner signs it as it is, or changed by the app. */
  sign(id: string, change?: (i: Item) => Item | null): Promise<void>;
  /** "Not now". */
  decline(id: string): Promise<void>;
  /** A server that needs no sign-in, added and signed with all its tools. */
  ready(
    s: FakeServer,
    o?: { name?: string; more?: JsonObject; change?: (i: Item) => Item | null },
  ): Promise<string>;
  call(w: { ctx: RunContext }, name: string, args?: JsonObject, op?: string): Promise<Called>;
  search(w: { ctx: RunContext }, query: string): Promise<Called>;
  /** The action that this call waits for, or has made. */
  actionOf(c: Called): Action;
  /** The owner answers the card of a call, and the call goes on. */
  answer(w: { ctx: RunContext }, c: Called, decision?: ApprovalDecision): Promise<Called>;
  /** What a call that waited gives, once what it waited for is there. */
  goOn(w: { ctx: RunContext }, c: Called): Promise<Called>;
  taint(w: AtWork, more: Partial<Labels>): void;
  addFolder: ReturnType<typeof folderAdder>;
}
export const words = (c: Pick<Called, 'content'>): string =>
  c.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
/**
 * Lets time pass in small steps until it is over, for a call that is made again after two seconds and for a program that has
 * to end. `isThere`: whether the daemon that was asked still runs. The call of one that is gone never ends, and nobody
 * lets time pass for it, or the test would go on for ever behind its last line. `step`: how much passes each time. Of work
 * that has a time limit of its own only little, or a slow Mac brings it over that.
 */
export async function inTime<T>(
  x: Pick<ConnectionsTest, 'clock'>,
  call: Promise<T>,
  isThere: () => boolean = () => true,
  step = 100,
): Promise<T> {
  let isOver = false;
  const mark = (): void => void (isOver = true);
  call.then(mark, mark);
  while (!isOver && isThere()) {
    await new Promise((r) => setTimeout(r, 20));
    await x.clock.advance(step);
  }
  return call;
}

/** Sets one field of the item of one tool. */
export const withTool =
  (tool: string, more: JsonObject) =>
  (i: Item): Item =>
    i.key.endsWith(`:${tool}`) ? { ...i, value: { ...i.value, ...more } } : i;

/** Servers as the daemon has them: real store, policy, signatures, Connections and executor. Only the web is ours. */
export async function mcpStart(
  t: TestContext,
  o: {
    wire?: (h: Host) => void;
    /** With the real sandbox, so that servers on this Mac run. */
    runs?: boolean;
    /** The services that the build knows, in the place of its own list. */
    directory?: unknown;
    /** Where the document of this program is published. */
    document?: string;
    /** Made-up services that this build does not have. */
    without?: readonly string[];
    /** Plays the model that reads an order of the owner. */
    readOwner?: ReadOwner;
  } = {},
): Promise<McpTest> {
  let got!: ReturnType<typeof wireTools>;
  const c = await connectionsStart(t, {
    ...(o.document === undefined ? {} : { document: o.document }),
    ...(o.without === undefined ? {} : { without: o.without }),
    ...(o.readOwner === undefined ? {} : { readOwner: o.readOwner }),
    more(h) {
      got = wireTools(h);
      o.wire?.(h);
      if (o.wire === undefined) h.provide('egressProxy', {} as never);
    },
    beside: ({ root }, web) => [
      coreToolsModule({
        ...{ folder: root, volumes: oneDisk(), helper: hostOfFiles() },
        toTrash: () => Promise.resolve(),
        quarantined: () => Promise.resolve(false),
      }),
      ...(o.runs === true ? [coreShellModule({ folder: root, canary: () => Promise.resolve([]) })] : []),
      mcpModule({ folder: root, ca: web.ca, directory: o.directory, ownMac: false }),
    ],
  });
  let calls = 0;
  const again = c.restart.bind(c);
  const x: McpTest = Object.assign(c, {
    get hub() {
      return c.port('mcpHub');
    },
    addFolder: folderAdder(c),
    async restart() {
      await again();
      await c.f.host?.need('mcp');
    },
    async rest() {
      for (let i = 0; i < 5; i += 1) {
        await c.clock.advance(0);
        await c.port('mcpHub').idle();
      }
    },
    gone: () => until('the rows are gone', () => c.read((r) => allServers(r)).length === 0),
    async put(config: JsonObject, w: { name?: string; more?: JsonObject; folder?: JsonObject } = {}) {
      const { name = 'tasks', more = {}, folder } = w;
      const definition = { mcpServers: { [name]: config }, ...(folder === undefined ? {} : { folder }) };
      const view = await c.add('mcp.address', { space: 'work', definition, ...more });
      await x.rest();
      return view;
    },
    mcp(id: string) {
      return c.read((r) => serverById(r, id)) ?? assert.fail('there is no such server');
    },
    async sheet(id: string) {
      const { pendingId } = await c.view(id);
      if (pendingId === undefined) return null;
      const { pending } = await c.route<{ pending: Sheet[] }>('GET /policy');
      return pending.find((s) => s.pendingId === pendingId) ?? assert.fail('the policy has no such change');
    },
    async sign(id: string, change?: (i: Item) => Item | null) {
      const sheet = await x.sheet(id);
      assert.ok(sheet !== null, 'nothing waits for a signature');
      const items = change === undefined ? null : sheet.items.flatMap((i) => change(i) ?? []);
      await confirm(c, items === null ? sheet : await stage(c, ...items));
      await x.rest();
    },
    async decline(id: string) {
      const sheet = await x.sheet(id);
      assert.ok(sheet !== null, 'nothing waits for a signature');
      await c.route('POST /policy/pending/{id}/decline', { params: { id: sheet.pendingId }, body: {} });
      await x.rest();
    },
    async ready(
      s: FakeServer,
      w: { name?: string; more?: JsonObject; change?: (i: Item) => Item | null } = {},
    ) {
      const { id } = await x.put({ url: s.url }, w);
      await x.sign(id);
      await x.sign(id, w.change);
      return id;
    },
    call: (w: { ctx: RunContext }, name: string, args: JsonObject = {}, op = 'call') =>
      got.executor.call(
        { id: `call_${++calls}`, name: 'tool_call', args: { op: 'call', name, operation: op, args } },
        w.ctx,
      ),
    search: (w: { ctx: RunContext }, query: string) =>
      got.executor.call({ id: `call_${++calls}`, name: 'tool_search', args: { op: 'search', query } }, w.ctx),
    actionOf(called: Called) {
      const row = c.read((r) =>
        r.prepare('SELECT id FROM actions WHERE step_id = ? ORDER BY id DESC').get([called.stepId]),
      );
      return row === undefined ? assert.fail(`no action: ${words(called)}`) : c.action(String(row['id']));
    },
    async answer(w: { ctx: RunContext }, called: Called, decision: ApprovalDecision = 'once') {
      c.decide(x.actionOf(called).id, decision);
      return x.goOn(w, called);
    },
    async goOn(w: { ctx: RunContext }, called: Called) {
      const { wait } = called;
      const ref = wait === undefined ? called.stepId : refOf(called.stepId, wait);
      const all = await got.executor.resume({ ...w.ctx, resumed: { ref, by: 'answer' } });
      w.ctx = { ...w.ctx };
      return (
        all.find((r) => r.result.stepId === called.stepId)?.result ?? assert.fail('the call did not go on')
      );
    },
    taint(w: AtWork, more: Partial<Labels>) {
      const { id } = w.ctx.beginStep({ kind: 'tool', tool: 'mail', operation: 'read' });
      w.ctx.endStep(id, { status: 'done' }, (tx) =>
        got.labels.add(tx, w.run.threadId, { ...NO_LABELS, ...more }, id),
      );
    },
  });
  await c.f.host?.need('mcp');
  return x;
}
