import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, View } from '@xinu/proto';
import { botCards } from '../../src/tools/bot-cards.ts';
import type { ToolContext, ToolResult } from '../../src/tools/types.ts';
import { LiveViews } from '../../src/views/live.ts';
import { viewOperations } from '../../src/views/operations.ts';
import { ViewRows } from '../../src/views/store.ts';
import { type Paired, paired } from '../support/paired.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { textAt } from './lab.ts';

/** The routes as the daemon that ships serves them, with a paired phone. The views are made as a run would make them. */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

type Send = (op: 'view' | 'page' | 'change', args: JsonObject, thread?: string) => Promise<JsonObject>;
async function host(t: TestContext): Promise<Paired & { thread: string; send: Send }> {
  const p = await paired(t, { realEngine: true });
  const { g } = p;
  const own = g.thread();
  const rows = new ViewRows({ clock: g.clock, blobs: () => g.host.port('blobs') });
  const parts = { host: () => g.host, rows: () => rows };
  const live = new LiveViews(parts);
  const operations = viewOperations({ ...parts, live: () => live, guide: '' });
  let n = 0;
  const send: Send = async (op, args, threadId = own) => {
    const runId = `run_${String(++n).padStart(26, '0')}`;
    const { signal } = new AbortController();
    const ctx = {
      ...{ runId, stepId: '', threadId, bot: 'primary', space: 'work', attended: true, clock: g.clock },
      ...{ blobs: g.host.port('blobs'), signal, stopping: signal, progress: () => undefined },
      cards: botCards({
        ...{ runId, threadId, labels: () => NO_LABELS },
        commit: (fn) => g.host.store.tx(fn),
      }),
      commit: (fn) => g.host.store.tx(fn),
    } as ToolContext;
    const { content }: ToolResult = await operations[op].run(args, ctx);
    const [first] = content;
    return JSON.parse(first?.type === 'text' ? first.text : '{}') as JsonObject;
  };
  return { ...p, thread: own, send };
}
const BILL: JsonObject = {
  title: 'The bill',
  lead: 'each',
  blocks: [
    { type: 'stat', id: 'each', label: 'Each', value: 40, unit: 'EUR' },
    { type: 'stepper', id: 'n', label: 'People', value: 3, min: 1, max: 9 },
  ],
  actions: [{ id: 'write', label: 'Write it out', does: { ask: 'Write it out for all.' } }],
};
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'none';
  } catch (e) {
    return /"code":"(\w+)"/.exec(String(e))?.[1] ?? String(e);
  }
};

test('view.tap: over the wire it is signed by one device, has one effect, and a command line cannot tap', async (t) => {
  const { g, phone, add, send } = await host(t);
  const path = `/views/${textAt(await send('view', { view: BILL }), 'viewId')}`;
  const got = await phone.call('GET', path);
  assert.equal((got['view'] as unknown as View).title, 'The bill');

  const tap = { rev: 1, action: 'write', values: { n: 4 } };
  const once = await phone.change('POST', `${path}/act`, { clientOpId: 'one', ...tap });
  const twice = await phone.change('POST', `${path}/act`, { clientOpId: 'one', ...tap });
  assert.deepEqual(twice, once);
  assert.deepEqual(Object.keys(once).sort(), ['messageId', 'runId', 'seq']);
  const taps = g.rows("SELECT device_id FROM messages WHERE role = 'owner'");
  assert.deepEqual(taps, [{ device_id: phone.id }]);
  assert.deepEqual((await phone.call('GET', path))['state'], { n: 4 });

  const cli = await add('cli');
  assert.equal(await codeOf(cli.change('POST', `${path}/act`, tap)), 'policy_blocked');
  assert.equal(((await cli.call('GET', path))['view'] as JsonObject)['rev'], 1);

  // A conversation that is private to one device, and a view in it, are not there for any other.
  const mac = await add('mac');
  const [asked] = g.rows("SELECT id FROM cards WHERE json_extract(body, '$.device.id') = ?", mac.id);
  await phone.answer(String(asked?.['id']), { action: 'ack' });
  const hidden = g.thread({ privateTo: mac.id });
  const secret = `/views/${textAt(await send('view', { view: BILL }, hidden), 'viewId')}`;
  assert.equal(await codeOf(phone.call('GET', secret)), 'not_found');
  assert.equal(await codeOf(phone.change('POST', `${secret}/act`, tap)), 'not_found');
  assert.equal(((await mac.call('GET', secret))['view'] as JsonObject)['rev'], 1);

  // Nor when it is kept, or was.
  await mac.change('POST', `${secret}/keep`, { name: 'Only here' });
  const kept = async (d: typeof phone, query = ''): Promise<number> =>
    ((await d.call('GET', `/views${query}`))['views'] as unknown[]).length;
  assert.deepEqual([await kept(mac), await kept(phone)], [1, 0]);
  for (const [method, end] of [
    ['POST', '/keep'],
    ['POST', '/places'],
    ['POST', '/simpler'],
    ['DELETE', ''],
  ] as const)
    assert.equal(await codeOf(phone.change(method, `${secret}${end}`, {})), 'not_found', end);
  assert.equal(await codeOf(phone.call('GET', `${secret}/revs`)), 'not_found');
  await mac.change('DELETE', secret, {});
  assert.deepEqual([await kept(mac, '?removed=true'), await kept(phone, '?removed=true')], [1, 0]);
  assert.equal(await codeOf(phone.change('POST', `${secret}/restore`, {})), 'not_found');
  assert.equal(await codeOf(cli.change('POST', `${path}/keep`, {})), 'policy_blocked');
});

test('view.keep: removing a page hides its words in updates and snapshots until restore', async (t) => {
  const { phone, send } = await host(t);
  const sent = await send('page', { view: BILL });
  const [id, card] = [textAt(sent, 'viewId'), textAt(sent, 'cardId')];
  const path = `/views/${id}`;
  const snapshot = async (): Promise<string | undefined> => {
    const found = (await phone.snapshot()).cards.find((c) => c.id === card);
    assert.ok(found?.kind === 'view');
    assert.deepEqual(found.body, { viewId: id, rev: 1, page: true });
    return found.fallback;
  };
  const words = 'The bill\nEach: 40 EUR';
  await phone.change('POST', `${path}/keep`, {});
  assert.equal(await snapshot(), words);
  await phone.change('DELETE', path, {});
  await phone.sync();
  const update = phone.applied().find((e) => e.type === 'card.updated');
  assert.ok(update);
  assert.equal(update.payload.card.id, card);
  assert.equal(update.payload.card.fallback, undefined);
  assert.equal(await snapshot(), undefined, 'a device that missed the removal');
  await phone.change('POST', `${path}/restore`, {});
  assert.equal(await snapshot(), words);
});

test('view.change: the owner takes a change back, and the bot is told before it changes on', async (t) => {
  const { g, phone, send } = await host(t);
  const sent = await send('page', { view: BILL });
  const [id, card] = [textAt(sent, 'viewId'), textAt(sent, 'cardId')];
  const undo = (rev: number): Promise<JsonObject> => phone.answer(card, { action: 'undo_change', rev });
  assert.equal(await codeOf(undo(1)), 'conflict', 'nothing was changed yet');

  const change = (rev: number): Promise<JsonObject> =>
    send('change', { change: { id, rev, ops: [{ op: 'set', block: { id: 'each', value: 50 } }] } });
  assert.equal((await change(1))['rev'], 2);
  const changed = await phone.call('GET', `/views/${id}`);
  assert.equal((changed['changed'] as JsonObject)['line'], 'Changed: “Each”.');
  assert.equal(await codeOf(undo(1)), 'conflict', 'a stale one');
  await undo(2);

  const back = await phone.call('GET', `/views/${id}`);
  const view = back['view'] as unknown as View;
  const [each] = view.blocks;
  assert.deepEqual([view.rev, each?.type === 'stat' && each.value], [3, 40]);
  assert.equal(back['changed'], undefined);
  const [row] = g.rows('SELECT state, body FROM cards WHERE id = ?', card);
  const body = JSON.parse(String(row?.['body'])) as JsonObject;
  assert.deepEqual([row?.['state'], body['rev'], body['page']], ['open', 3, true]);
  assert.equal(await codeOf(undo(3)), 'conflict', 'only a change of the bot');

  assert.equal(((await change(2))['faults'] as JsonObject[])[0]?.['code'], 'stale');
  assert.equal((await change(3))['rev'], 4);
  await phone.answer(card, { action: 'keep', name: 'Dinner' });
  const { views } = await phone.call('GET', '/views');
  assert.deepEqual(
    (views as JsonObject[]).map((v) => [v['id'], v['name']]),
    [[id, 'Dinner']],
  );
  assert.equal(await codeOf(phone.answer(card, 'yes')), 'invalid_argument');
});

test('view.check: a picture is one that this conversation shows, and an app gets it through the view', async (t) => {
  const { g, phone, add, send, thread } = await host(t);
  const blobs = g.host.port('blobs');
  const about = { mediaType: 'image/png', origin: 'owner', labels: NO_LABELS } as const;
  const put = (data: Buffer): string => g.host.store.tx((tx) => blobs.putIn(tx, data, about)).sha256;
  const shown = put(PNG);
  const elsewhere = put(Buffer.concat([PNG, Buffer.from('2')]));
  const page = put(Buffer.from('<script>1</script>'));
  const attach = (threadId: string, blob: string): void => {
    const block = { type: 'attachment' as const, blob, mediaType: 'image/png', name: 'a.png', size: 1 };
    const by = { role: 'bot', source: 'bot', origin: 'agent' } as const;
    g.host.store.tx((tx) => tx.putMessage({ ...by, threadId, blocks: [block] }));
  };
  attach(thread, shown);
  attach(thread, page);
  attach(g.thread(), elsewhere);
  const pictures = (...list: string[]): JsonObject => ({
    view: {
      title: 'The hall',
      blocks: [{ type: 'media', kind: 'row', pictures: list.map((blob) => ({ blob })) }],
    },
  });
  const good = await send('view', pictures(shown));
  assert.ok(good['viewId'], JSON.stringify(good));
  for (const [name, blob] of [
    ['of another conversation', elsewhere],
    ['no picture', page],
    ['not there', 'a'.repeat(64)],
  ] as const) {
    const [fault] = (await send('view', pictures(shown, blob)))['faults'] as JsonObject[];
    assert.deepEqual(
      [fault?.['code'], fault?.['path']],
      ['no_such_file', 'blocks.media1.pictures[1].blob'],
      name,
    );
  }
  // A row stands without its picture. A digest among the cells is a text and opens nothing.
  const mac = await add('mac');
  const quiet = g.thread({ privateTo: mac.id });
  const rows = [{ title: 'A', picture: elsewhere, cells: { blob: elsewhere } }];
  const list = await send('view', { view: { title: 'Rooms', blocks: [{ type: 'list', rows }] } }, quiet);
  assert.deepEqual(list['mended'], [{ path: 'blocks.list1.rows[0].picture', code: 'no_picture' }]);

  // The message goes, and the picture stays with the view that shows it.
  g.host.store.tx((tx) => blobs.dropRef(tx, shown));
  const [held] = g.rows('SELECT refs FROM blobs WHERE sha256 = ?', shown);
  assert.equal(held?.['refs'], 1);
  assert.equal((await phone.raw('GET', `/blobs/${shown}`)).status, 200);
});
