import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { parseHandle } from '../../src/connectors/shared/handles.ts';
import { app } from './connections-journey.ts';
import { InventedTexts } from './fake-texts.ts';
import { type Shown, call, cardOf, says, writes } from './fake-telegram/desk.ts';
import { textOf } from './loop-lab.ts';
import { mayConnect } from './mail-daemon.ts';
import { until } from './model-lab.ts';
import type { Turn } from './scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const SAM = '+12125550101';
export const KIM = '+12125550102';
export const LEE = '+12125550103';

export interface TextDesk {
  d: WholeDaemon;
  texts: InventedTexts;
  /** What the model says next. Without one it says that it is done. */
  next: Turn[];
  phone: ReturnType<typeof app>;
}
/** The daemon as it ships, on a Mac whose texts are invented. */
export async function textDesk(
  t: TestContext,
  o: Omit<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'fixtures' | 'rules'> = {},
  texts = new InventedTexts(),
): Promise<TextDesk> {
  const next: Turn[] = [];
  const d = await wholeDaemon(t, () => next.shift() ?? says('Done.'), {
    ...{ switches: { 'apple.messages': true }, ...o, fixtures: texts.fixtures, rules: mayConnect },
  });
  texts.now = () => d.host.clock.now();
  for (const name of ['connections', 'apple-messages', 'outbound', 'scheduler', 'triggers'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  return { d, texts, next, phone: app(d.phone) };
}
/** The connection, once the right is there. Gives its id. */
export async function connectTexts({ phone }: Pick<TextDesk, 'phone'>, space = 'personal'): Promise<string> {
  const { id } = await phone.add('apple_messages', space);
  assert.equal((await phone.check(id))['status'], 'connected');
  return id;
}
/** Somebody whom the owner keeps under this name, with these numbers and addresses. */
export function keeps({ d }: Pick<TextDesk, 'd'>, name: string, ...handles: string[]): string {
  const people = d.host.port('people');
  const [first, ...more] = handles.map(
    (h) => parseHandle(h.includes('@') ? 'email' : 'phone', h) ?? assert.fail(h),
  );
  return d.store.tx((t) => {
    const made = people.ensure(t, { space: 'personal' }, first ?? assert.fail(), name, 'owner');
    const { entityId } = made ?? assert.fail('this is the owner');
    for (const h of more) people.give(t, entityId, h);
    return entityId;
  });
}
/** What the model is given when it uses the tool once. */
export async function given(x: TextDesk, operation: string, args: JsonObject): Promise<string> {
  x.next.push(call('tool_call', { op: 'call', name: 'messages', operation, args }), says('Read.'));
  await x.d.ask(await x.d.thread(), 'Look at my texts.');
  assert.equal(x.next.length, 0);
  return textOf(x.d.script.seen.at(-1));
}
/** The bot is told to write to these. Gives the thread, and whether a draft came of it is for the test to see. */
export async function asks(
  x: TextDesk,
  account: string,
  recipients: JsonObject[],
  text: string,
  more: JsonObject = {},
): Promise<string> {
  const args = { op: 'draft', channel: 'text', account, recipients, brief: 'say so', ...more };
  x.next.push(call('draft_message', args), writes(text), says('It is on the card.'));
  const thread = await x.d.thread();
  await x.d.ask(thread, `Text them: ${text}`);
  return thread;
}
export async function drafts(
  x: TextDesk,
  account: string,
  to: string[],
  text: string,
  more: JsonObject = {},
): Promise<Shown> {
  const recipients = to.map((handle) => ({ handle }));
  return cardOf(x.d, 'thread_id = ?', await asks(x, account, recipients, text, more));
}
export const isSent = ({ d }: Pick<TextDesk, 'd'>, card: Shown): Promise<void> =>
  until('it has gone', () => cardOf(d, 'id = ?', card.cardId).state === 'sent');
