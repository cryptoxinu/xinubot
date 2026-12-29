import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { TextSource } from '../../src/connectors/apple-messages/source.ts';
import { SMS_STARTS_NOTHING, STORE_CHANGED } from '../../src/connectors/apple-messages/words.ts';
import type { Look } from '../../src/scheduler/triggers/port.ts';
import { type TextParts, textParts } from '../support/text-parts.ts';

const [NORA, KIM] = ['+12125550101', '+12125550102'];
const MINUTE = 60_000;

function watching(x: TextParts, filter: Json) {
  const { clock, store, connector: texts, mask } = x;
  const source = new TextSource({ clock, store, texts, mask });
  const watch = {
    trigger: { kind: 'message', account: x.account, filter },
    space: 'work',
  } as unknown as Parameters<TextSource['poll']>[0];
  let state: Json = source.begin();
  const look = async (): Promise<Look> => {
    const found = await source.poll(watch, state, new AbortController().signal);
    ({ state } = found);
    return found;
  };
  return { source, watch, look };
}
const told = (l: Look): unknown[] => l.firings.map((f) => (f.event as { ref: unknown }).ref);

test('texts.source: what is there already starts nothing, a new text of the right person starts work under one key', async (t) => {
  const x = await textParts(t);
  const { texts } = x;
  const nora = texts.chat([NORA]);
  const kim = texts.chat([KIM]);
  texts.says(nora, 'From before.');
  const { look } = watching(x, [{ field: 'from', op: 'equals', value: NORA }]);
  assert.deepEqual((await look()).firings, []);
  const m = texts.says(nora, 'Dinner on Friday?');
  texts.says(kim, 'Not me.');
  texts.says(nora, 'My own answer.', { sender: 'owner' });
  const found = await look();
  assert.deepEqual(told(found), [{ channel: 'text', account: x.account, chat: nora.chat }]);
  const [firing] = found.firings;
  assert.equal(firing?.key, `text:${x.account}:${m.id}`);
  assert.ok(firing.labels?.untrusted && firing.labels.private);
  assert.deepEqual((await look()).firings, [], 'and never again');
});

test('texts.source: a text that lets somebody in starts nothing, nor do the texts of years that Messages fetches', async (t) => {
  const x = await textParts(t);
  const { texts } = x;
  const nora = texts.chat([NORA]);
  const { look } = watching(x, [{ field: 'from', op: 'equals', value: NORA }]);
  await look();
  texts.says(nora, 'Your verification code is 482913.');
  texts.says(nora, `Sign in: https://shop.example/in?token=${'a1b2c3d4'.repeat(3)}`);
  texts.says(nora, 'From last year.', { at: x.clock.now() - 365 * 24 * 60 * MINUTE });
  assert.deepEqual((await look()).firings, []);
  texts.says(nora, 'A clock that is slow.', { at: x.clock.now() - 4 * MINUTE });
  assert.equal((await look()).firings.length, 1);
});

test('texts.source: an SMS proves nobody, so it starts nothing by its number alone, and the owner is told once', async (t) => {
  const x = await textParts(t);
  const { texts } = x;
  const nora = texts.chat([NORA], { service: 'sms' });
  const from = { field: 'from', op: 'equals', value: NORA };
  const { look } = watching(x, [from]);
  await look();
  texts.says(nora, 'Dinner on Friday?');
  const first = await look();
  assert.deepEqual([first.firings, first.tells], [[], [SMS_STARTS_NOTHING]]);
  texts.says(nora, 'Hello?');
  const second = await look();
  assert.deepEqual([second.firings, second.tells], [[], undefined]);

  const anyone = watching(x, [from, { field: 'authenticated', op: 'equals', value: 'false' }]);
  await anyone.look();
  texts.says(nora, 'And now?');
  const [firing] = (await anyone.look()).firings;
  assert.equal((firing?.event as { authenticated?: boolean } | undefined)?.authenticated, false);
});

test('texts.source: a filter goes by what a bot may read of a text', async (t) => {
  const x = await textParts(t);
  const nora = x.texts.chat([NORA]);
  const secret = 'hunter2-Vale';
  const { look } = watching(x, [{ field: 'text', op: 'contains', value: secret }]);
  const { look: other } = watching(x, [{ field: 'text', op: 'contains', value: 'guest network' }]);
  await look();
  await other();
  const said = `For the guest network, password: ${secret}`;
  assert.ok(!x.mask(said).text.includes(secret));
  x.texts.says(nora, said);
  assert.equal((await look()).firings.length, 0);
  assert.equal((await other()).firings.length, 1);
});

test('texts.source: more than one look takes are fetched at once, each of them once', async (t) => {
  const x = await textParts(t);
  const nora = x.texts.chat([NORA]);
  const { look } = watching(x, [{ field: 'text', op: 'contains', value: 'number' }]);
  await look();
  for (let n = 0; n < 230; n += 1) x.texts.says(nora, `number ${n}`);
  const keys: string[] = [];
  for (let n = 0; n < 10; n += 1) {
    const { firings, more } = await look();
    keys.push(...firings.map((f) => f.key));
    if (more !== true) break;
  }
  assert.deepEqual([keys.length, new Set(keys).size], [230, 230]);
});

test('texts.source: another store is told to the owner, and a paused account keeps its place', async (t) => {
  const x = await textParts(t);
  const { texts, p } = x;
  const nora = texts.chat([NORA]);
  const { look } = watching(x, [{ field: 'from', op: 'equals', value: NORA }]);
  await look();
  texts.begins();
  texts.says(nora, 'Who knows whether this is new.');
  const reset = await look();
  assert.deepEqual([reset.firings, reset.tells], [[], [STORE_CHANGED]]);
  const pause = (on: number): void =>
    p.tx((tx) => void tx.prepare('UPDATE accounts SET paused = ? WHERE id = ?').run([on, x.account]));
  pause(1);
  texts.says(nora, 'While it is paused.');
  const asked = texts.asked.length;
  assert.deepEqual((await look()).firings, []);
  assert.equal(texts.asked.length, asked, 'nothing was read');
  pause(0);
  assert.equal((await look()).firings.length, 1);
});

test('texts.source: only an account of Messages in the same space can be watched, with a filter', async (t) => {
  const x = await textParts(t);
  const { source, watch } = watching(x, [{ field: 'from', op: 'equals', value: NORA }]);
  const check = (w: object): void => x.p.read((r) => source.check(r, { ...watch, ...w }));
  check({});
  assert.throws(() => check({ space: 'personal' }));
  assert.throws(() => check({ trigger: { ...watch.trigger, account: x.p.mail } }));
  assert.throws(() => check({ trigger: { ...watch.trigger, filter: [] } }));
});
