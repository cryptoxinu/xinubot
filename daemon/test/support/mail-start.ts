import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Account } from '../../src/connections/types.ts';
import { rowOf } from '../../src/connections/rows.ts';
import type { MailPort } from '../../src/connectors/mail/module.ts';
import { mailModule } from '../../src/connectors/mail/module.ts';
import type { RunContext } from '../../src/engine/types.ts';
import type { Host } from '../../src/host.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import { type MailSwitch, mailKey } from '../../src/policy/mail-items.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import { refOf } from '../../src/tools/outcome.ts';
import type { Called } from '../../src/tools/types.ts';
import { wireTools } from '../../src/tools/wire.ts';
import { type ConnectionsTest, type SignInOptions, connectionsStart } from './connections-start.ts';
import type { Person } from './fake-auth/server.ts';
import { FakeMail, type MailBox, type MailProvider } from './fake-mail/index.ts';
import { hostOfFiles, oneDisk } from './mac-disk.ts';
import { inTime } from './mcp-start.ts';

/** A question that was turned away and may go nowhere else. */
export interface Refused {
  runId: string;
  account: string;
  query: string;
  reason: string | undefined;
}
export interface MailTest extends ConnectionsTest {
  mails: FakeMail;
  readonly mailPort: MailPort;
  refusedSearches: Refused[];
  /** Signs this person in and gives the id of their mail account, in the space `work` unless it is said. */
  link(provider: MailProvider, person: Person, o?: SignInOptions): Promise<string>;
  /** The owner has signed that mail may leave from this account, or that new mail in it may start work, or not any more. */
  may(id: string, of: MailSwitch, isOn?: boolean): void;
  box(p: Person): MailBox;
  account(id: string): Account;
  /** A call of the tool, as a model makes it. Time goes on until it is over. */
  tool(w: { ctx: RunContext }, op: string, args: JsonObject): Promise<Called>;
  /** The same in a run of its own: the engine ends one that asks the same three times, or fails five times in a row. */
  alone(op: string, args: JsonObject): Promise<Called>;
  /** What a call that waited gives, once what it waited for is there, or its time is over. */
  goOn(w: { ctx: RunContext }, c: Called, by?: 'answer' | 'expired' | 'decision'): Promise<Called>;
  /** Only begins that, and no time goes on. */
  beginOn(w: { ctx: RunContext }, c: Called, by?: 'answer' | 'expired' | 'decision'): Promise<Called>;
}

/** The facts of a result, which stand in its first text. */
export function factsOf(c: Called): JsonObject {
  const [first] = c.content;
  assert.ok(c.isError !== true && first?.type === 'text', textOf(c));
  return JSON.parse(first.text) as JsonObject;
}
export const mailsOf = (c: Called): JsonObject[] => factsOf(c)['mails'] as JsonObject[];
export const textOf = (c: Pick<Called, 'content'>): string =>
  c.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');

/** The mail of made-up people, read by the real module through real Connections, policy, tools and store. */
export async function mailStart(
  t: TestContext,
  o: { more?: (h: Host) => void; readOwner?: ReadOwner } = {},
): Promise<MailTest> {
  let got!: ReturnType<typeof wireTools>;
  const refusedSearches: Refused[] = [];
  const c = await connectionsStart(t, {
    mail: 'ships',
    ...(o.readOwner === undefined ? {} : { readOwner: o.readOwner }),
    more(h) {
      got = wireTools(h);
      h.provide('refusedSearches', {
        refuse: (runId, account, query, reason) =>
          void refusedSearches.push({ runId, account, query, reason }),
      });
      o.more?.(h);
    },
    beside: ({ root }, web) => [
      coreToolsModule({
        folder: root,
        toTrash: () => Promise.resolve(),
        volumes: oneDisk(),
        helper: hostOfFiles(),
      }),
      mailModule({ ca: web.ca }),
    ],
  });
  let [calls, signed] = [0, 0];
  const again = c.restart.bind(c);
  let starts = 0;
  const x: MailTest = Object.assign(c, {
    mails: new FakeMail(c.web, c.clock, { google: c.auth.google, microsoft: c.auth.microsoft }),
    refusedSearches,
    mailPort: c.port('mail'),
    async restart() {
      starts += 1;
      await again();
      await c.f.host?.need('mail');
      Object.assign(x, { mailPort: c.port('mail') });
    },
    async link(provider: MailProvider, person: Person, w: SignInOptions = {}) {
      const all: SignInOptions = { space: 'work', parts: [`${provider}_mail`], keep: true, ...w };
      const v = await inTime(c, c.connect(provider, c.auth[provider], person, all));
      const id =
        v.parts?.find((p) => p.service === `${provider}_mail`)?.id ?? assert.fail('there is no mail');
      await caughtUp(x, id);
      return id;
    },
    may(id: string, of: MailSwitch, isOn = true) {
      const key = mailKey(id, of);
      c.item('thing_setting', key, isOn ? true : null);
      // Each time that the owner signs, a row of its own takes the place of the one before.
      c.tx((tx) =>
        tx.prepare('UPDATE policy_items SET id = ? WHERE key = ?').run([`prp_test_${++signed}`, key]),
      );
    },
    box: (p: Person) => x.mails.box(p),
    account: (id: string) => c.read((r) => rowOf(r, id)),
    tool: (w: { ctx: RunContext }, operation: string, args: JsonObject) =>
      inTime(
        c,
        got.executor.call(
          { id: `call_${++calls}`, name: 'tool_call', args: { op: 'call', name: 'mail', operation, args } },
          w.ctx,
        ),
      ),
    async alone(operation: string, args: JsonObject) {
      const w = await x.atWork();
      const called = await x.tool(w, operation, args);
      await w.end();
      return called;
    },
    goOn: (w: { ctx: RunContext }, called: Called, by?: 'answer' | 'expired' | 'decision') =>
      inTime(c, x.beginOn(w, called, by)),
    async beginOn(w: { ctx: RunContext }, called: Called, by: 'answer' | 'expired' | 'decision' = 'answer') {
      const { wait } = called;
      const ref = wait === undefined ? called.stepId : refOf(called.stepId, wait);
      const mine = starts;
      const resumed = got.executor.resume({ ...w.ctx, resumed: { ref, by } });
      const all = await inTime(c, resumed, () => mine === starts);
      // The engine takes the run up again with a context of its own, in which no earlier call waits.
      w.ctx = { ...w.ctx };
      return (
        all.find((r) => r.result.stepId === called.stepId)?.result ?? assert.fail('the call did not go on')
      );
    },
  });
  await c.f.host?.need('mail');
  return x;
}

/** Until the addresses of the owner stand in the account. */
export async function caughtUp(x: MailTest, id: string): Promise<void> {
  for (let n = 0; n < 200; n += 1) {
    if (x.account(id).config['address'] !== undefined) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
    await x.clock.advance(100);
  }
  assert.fail('the mail account does not catch up');
}
