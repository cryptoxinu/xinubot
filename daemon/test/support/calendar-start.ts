import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { ApprovalDecision, JsonObject, NoticeAction } from '@xinu/proto';
import type { ProposalDraft } from '../../src/bots/proposals.ts';
import type { Account } from '../../src/connections/types.ts';
import { rowOf } from '../../src/connections/rows.ts';
import { calendarModule } from '../../src/connectors/calendar/module.ts';
import type { Action, RunContext } from '../../src/engine/types.ts';
import type { Host } from '../../src/host.ts';
import { noticeActs } from '../../src/gateway/ports.ts';
import type { ReadOrder } from '../../src/policy/order-reader.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import type { Called } from '../../src/tools/types.ts';
import { CALENDAR_CHANGED } from '../../src/tools/calendar/undo.ts';
import type { ReadAudience } from '../../src/tools/contacts/audience-reader.ts';
import { refOf } from '../../src/tools/outcome.ts';
import { readBlob } from '../../src/tools/stored.ts';
import { wireTools } from '../../src/tools/wire.ts';
import { type ConnectionsTest, type SignInOptions, connectionsStart } from './connections-start.ts';
import { phone } from './engine-start.ts';
import type { Person } from './fake-auth/server.ts';
import { type Book, type CalendarProvider, FakeCalendars } from './fake-calendar/index.ts';
import { inTime } from './mcp-start.ts';
import { textOf } from './mail-start.ts';

type At = { ctx: RunContext };
export interface CalendarTest extends ConnectionsTest {
  calendars: FakeCalendars;
  /** Signs this person in and gives the id of their calendar account, in the space `work` unless it is said. */
  link(provider: CalendarProvider, person: Person, o?: SignInOptions & { reads?: true }): Promise<string>;
  /** The same for the address book of this person. */
  linkBook(provider: CalendarProvider, person: Person, o?: SignInOptions): Promise<string>;
  /** The owner allows this account to be changed too. */
  allow(id: string, provider: CalendarProvider, person: Person): Promise<void>;
  book(p: Person): Book;
  account(id: string): Account;
  /** A call of the tool, as a model makes it. Time goes on until it is over. Without a name it is `calendar`. */
  tool(w: At, op: string, args: JsonObject, name?: string): Promise<Called>;
  /** Only begins it: for a call that is held for good, which no time brings to its end. */
  begin(w: At, op: string, args: JsonObject, name?: string): Promise<Called>;
  /** The same in a run of its own. */
  alone(op: string, args: JsonObject, name?: string): Promise<Called>;
  /** What a call that waited gives. */
  goOn(w: At, c: Called, by?: 'answer' | 'expired' | 'decision'): Promise<Called>;
  /** Only begins that, as `begin` does. */
  beginOn(w: At, c: Called, by?: 'answer' | 'expired' | 'decision'): Promise<Called>;
  /** The owner answers the card of a call, and the call goes on. */
  answer(w: At, c: Called, decision?: ApprovalDecision): Promise<Called>;
  actionOf(c: Called): Action;
  /** The text that the owner reads before they say yes. */
  shownFor(c: Called): Promise<string>;
  /** What was suggested to the owner. */
  proposed: ProposalDraft[];
  /** The notices with Undo, the oldest first. */
  changes(): { id: string; state: string; body: JsonObject }[];
  /** The owner presses a button of this notice. */
  press(card: string, action: NoticeAction): void;
  /** The owner presses Undo on this one, or on the newest, and it is looked at until the end. */
  undo(card?: string): Promise<void>;
}
export { factsOf, textOf } from './mail-start.ts';

/** 15 January 2027, a Friday, 9 in the morning in Vienna: when every test begins. */
export const ZONE = 'Europe/Vienna';

/** The calendars of made-up people, read and changed by the real module through real Connections, policy, tools and store. */
export async function calendarStart(
  t: TestContext,
  o: { zone?: string; wire?: (h: Host) => void; readOrder?: ReadOrder; readAudience?: ReadAudience } = {},
): Promise<CalendarTest> {
  let got!: ReturnType<typeof wireTools>;
  const proposed: ProposalDraft[] = [];
  const c = await connectionsStart(t, {
    ...{ mail: 'ships', calendar: 'ships' },
    ...(o.readOrder === undefined ? {} : { readOrder: o.readOrder }),
    more(h) {
      got = wireTools(h);
      h.provide('proposals', {
        queue: (_: unknown, d: ProposalDraft) => proposed.push(d) && 'prp_1',
        open: () => [],
      } as never);
      o.wire?.(h);
    },
    beside: (_, web) => [
      calendarModule({
        ca: web.ca,
        ...(o.readAudience === undefined ? {} : { readAudience: o.readAudience }),
      }),
    ],
  });
  const auth = { google: c.auth.google, microsoft: c.auth.microsoft };
  let calls = 0;
  const again = c.restart.bind(c);
  const linked = async (
    provider: CalendarProvider,
    person: Person,
    part: string,
    w: SignInOptions,
  ): Promise<string> => {
    const all: SignInOptions = { space: 'work', parts: [part], keep: true, ...w };
    const v = await inTime(c, c.connect(provider, auth[provider], person, all));
    const id = v.parts?.find((p) => p.service === part)?.id ?? assert.fail(`there is no ${part}`);
    for (let n = 0; x.account(id).config['address'] === undefined; n += 1) {
      assert.ok(n < 200, 'nobody learns whose account it is');
      await new Promise((resolve) => setTimeout(resolve, 10));
      await x.clock.advance(100);
    }
    return id;
  };
  const x: CalendarTest = Object.assign(c, {
    proposed,
    calendars: new FakeCalendars(c.web, c.clock, auth),
    async restart(...args: Parameters<ConnectionsTest['restart']>) {
      await again(...args);
      await c.f.host?.need('calendar-contacts');
    },
    async link(
      provider: CalendarProvider,
      person: Person,
      { reads, ...w }: SignInOptions & { reads?: true } = {},
    ) {
      const id = await linked(provider, person, `${provider}_calendar`, w);
      if (reads !== true) await x.allow(id, provider, person);
      x.calendars.asked.length = 0;
      return id;
    },
    async linkBook(provider: CalendarProvider, person: Person, w: SignInOptions = {}) {
      const id = await linked(provider, person, `${provider}_contacts`, w);
      x.calendars.asked.length = 0;
      return id;
    },
    async allow(id: string, provider: CalendarProvider, person: Person) {
      const { url } = await inTime(c, x.open(id, { use: 'read_write' }));
      await inTime(c, x.finish(id, auth[provider].consent(url, { as: person })));
    },
    book: (p: Person) => x.calendars.book(p),
    account: (id: string) => c.read((r) => rowOf(r, id)),
    begin: (w: At, operation: string, args: JsonObject, name = 'calendar') =>
      got.executor.call(
        {
          ...{ id: `call_${++calls}`, name: 'tool_call' },
          args: { op: 'call', name, operation, args },
        },
        w.ctx,
      ),
    tool: (w: At, operation: string, args: JsonObject, name?: string) =>
      inTime(c, x.begin(w, operation, args, name)),
    async alone(operation: string, args: JsonObject, name?: string) {
      const w = await x.atWork();
      const called = await x.tool(w, operation, args, name);
      await w.end();
      return called;
    },
    goOn: (w: At, called: Called, by: 'answer' | 'expired' | 'decision' = 'answer') =>
      inTime(c, x.beginOn(w, called, by)),
    async beginOn(w: At, called: Called, by: 'answer' | 'expired' | 'decision' = 'answer') {
      const { wait } = called;
      const ref = wait === undefined ? called.stepId : refOf(called.stepId, wait);
      // As in the engine: what the run does next, it does as the one that went on.
      w.ctx = { ...w.ctx, resumed: { ref, by } };
      const all = await got.executor.resume(w.ctx);
      return (
        all.find((r) => r.result.stepId === called.stepId)?.result ?? assert.fail('the call did not go on')
      );
    },
    answer(w: At, called: Called, decision: ApprovalDecision = 'once') {
      c.decide(x.actionOf(called).id, decision);
      return x.goOn(w, called, 'decision');
    },
    actionOf(called: Called) {
      const row = c.read((r) =>
        r.prepare('SELECT id FROM actions WHERE step_id = ? ORDER BY id DESC').get([called.stepId]),
      );
      return row === undefined ? assert.fail(`no action: ${textOf(called)}`) : c.action(String(row['id']));
    },
    async shownFor(called: Called) {
      return new TextDecoder().decode(await readBlob(c.port('blobs'), x.actionOf(called).payloadBlob));
    },
    changes: () => c.cards('notice').filter((n) => n.body['code'] === CALENDAR_CHANGED),
    press(id: string, action: NoticeAction) {
      const by = { ...c.context(), deviceId: c.phone.deviceId };
      c.tx((tx) => {
        const card = visibleCard(tx, id, by.deviceId);
        if (card.kind !== 'notice' || !card.body.actions.includes(action))
          return assert.fail(`the card has no button ${action}`);
        const { act } = noticeActs.get(card.body.code) ?? assert.fail('nobody hears the tap');
        if (act(tx, card, action as Parameters<typeof act>[2], by) !== 'stays')
          tx.updateCard(id, { state: 'resolved', resolvedBy: by.deviceId });
      });
    },
    async undo(card = x.changes().at(-1)?.id ?? assert.fail('there is nothing to undo')) {
      x.press(card, 'undo');
      for (let n = 0; n < 40; n += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        await c.clock.advance(100);
        if (
          c.read((r) => r.prepare('SELECT 1 FROM cursors WHERE stream = ?').get([`card:${card}`])) ===
          undefined
        )
          return;
      }
    },
  });
  await c.f.host?.need('calendar-contacts');
  phone(c, o.zone ?? ZONE);
  return x;
}
export const eventsOf = (facts: JsonObject): JsonObject[] => facts['events'] as JsonObject[];
