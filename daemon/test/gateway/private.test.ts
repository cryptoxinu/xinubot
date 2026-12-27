import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROUTES, type JsonObject, type RouteId } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { Visibility } from '../../src/gateway/private.ts';
import { routes } from '../../src/routes.ts';
import type { Statement } from '../../src/store/driver.ts';
import { putAction, putCard, question } from '../support/cards.ts';
import { paired } from '../support/paired.ts';
import { until } from '../support/scripted-client.ts';

/** What a route needs before it looks for anything. */
const QUERY: Partial<Record<RouteId, string>> = {
  'GET /sync': '?after=0&epoch=1',
  'GET /state': '?after=0',
  'GET /vault/items/{id}/words': '?messageId=msg_01JZ0000000000000000000000',
};

test('thread.private_to: no other device gets a word of it, and none may answer', async (t) => {
  const { g, phone, add } = await paired(t, {
    wire: (h) => h.provide('notify', { askBack: () => undefined, cardAgain: () => Promise.resolve([]) }),
  });
  const mac = await add('mac');
  const cli = await add('cli');
  const away = await add('mac');
  await away.sync();
  const canary = 'papaya-for-two';
  const open = g.thread();
  const thread = g.thread({ privateTo: phone.id, title: canary });
  await mac.sync();
  await mac.connect();
  await cli.sync();
  await cli.connect();

  // Everything a private thread can hold.
  await phone.send(open, 'for all');
  const bytes = Buffer.from(`${canary} in a file`);
  const file = sha256Hex(bytes);
  await phone.call('POST', '/blobs', new Uint8Array(bytes), { headers: { 'content-type': 'text/plain' } });
  const attached = {
    type: 'attachment',
    blob: file,
    name: canary,
    mediaType: 'text/plain',
    size: bytes.length,
    inputKind: 'attached',
  };
  const { runId } = await phone.change('POST', `/threads/${thread}/messages`, {
    blocks: [{ type: 'text', text: canary, inputKind: 'typed' }, attached],
  });
  const card = putCard(g, thread, question(canary));
  const { actionId, cardId } = putAction(g, thread, runId as string);
  await phone.putState(`unsent:${thread}`, { text: canary, ranges: [], attachments: [] });
  await phone.putState(`read:${thread}`, { seq: 1 });
  g.host.store.tx((tx) => g.audit.append(tx, { kind: 'action', body: { actionId, note: canary } }));
  g.host.port('deltas').push({ threadId: thread, messageId: 'msg_1', blockIndex: 0, text: canary });
  await g.clock.advance(100);
  // The second Mac comes back between two cards.
  await away.connect();
  const second = putCard(g, thread, question(`${canary} again`));
  const head = (): number => g.host.store.head().seq;
  await until(() => [mac, cli, away].every((d) => d.cursor === head()));

  const places: Record<string, string> = { id: thread, sha: file };
  const reads = (Object.keys(ROUTES) as RouteId[]).filter((id) => {
    const { method, auth } = ROUTES[id];
    return method === 'GET' && auth !== 'none' && (routes.get(id) !== undefined || id === 'GET /blobs/{sha}');
  });
  assert.ok(reads.length >= 9);
  for (const d of [mac, cli, away]) {
    for (const id of reads) {
      const query = QUERY[id] ?? '';
      const path = ROUTES[id].path.replace(/\{(\w+)\}/g, (_, name: string) => places[name] ?? '');
      const answer = await d.raw('GET', `${path}${query}`);
      assert.ok(!answer.bytes.toString().includes(canary), `${d.kind} ${id}`);
      const isClosed = d.kind === 'cli' && /^GET \/vault\/items\/\{id\}\/(envelope|words)$/.test(id);
      if (path !== ROUTES[id].path)
        assert.equal(answer.status, isClosed ? 403 : 404, `${id} ${answer.bytes.toString()}`);
    }
    await d.sync();
    await d.snapshot(0);
    assert.ok(!JSON.stringify([d.frames(), d.snapshots, d.state()]).includes(canary), d.kind);
    const refused = async (path: string, body: JsonObject = {}): Promise<void> =>
      assert.rejects(d.change('POST', path, body), { code: 'not_found' }, `${d.kind} ${path}`);
    for (const c of [card, second, cardId])
      await refused(`/cards/${c}/answer`, { answer: { option: 'the red one' } });
    await refused(`/actions/${actionId}/decision`, { decision: 'deny' });
    await refused(`/runs/${runId as string}/cancel`);
    await refused(`/threads/${thread}/messages`, {
      blocks: [{ type: 'text', text: 'x', inputKind: 'typed' }],
    });
    if (d.kind === 'cli') continue;
    await refused(`/cards/${card}/seen`);
    await refused(`/cards/${card}/notify`);
    await refused(`/threads/${open}/messages`, { blocks: [attached] });
    await assert.rejects(d.putState(`read:${thread}`, { seq: 1 }), { code: 'not_found' });
  }
  // Under each number that is hidden the others got `withheld`, and what is for all came whole.
  const [log] = [mac.frames().map((f) => f.frame)];
  const hidden = log.filter((f) => f['type'] === 'withheld');
  assert.ok(hidden.length >= 5);
  for (const f of hidden) assert.deepEqual(Object.keys(f).sort(), ['at', 'payload', 'seq', 'type']);
  assert.ok(JSON.stringify(log).includes('for all'));
  // Beside the questions whose the other devices are, which every one of them has.
  const inbox = async (d: typeof mac): Promise<unknown[]> =>
    ((await d.call('GET', '/inbox'))['cards'] as { kind: string }[]).filter((c) => c.kind !== 'notice');
  assert.deepEqual(await inbox(mac), []);
  assert.equal((await inbox(phone)).length, 3);
  assert.equal(g.engine.told.filter((x) => x.startsWith('cancel')).length, 0);

  // Its owner device sees all of it.
  await phone.sync();
  // Its own enrolment is the one thing it is not told of.
  assert.deepEqual(
    phone
      .applied()
      .filter((e) => e.type === 'withheld')
      .map((e) => e.seq),
    [2],
  );
  const got = await phone.raw('GET', `/blobs/${file}`);
  assert.deepEqual([got.status, got.signed, got.bytes.toString()], [200, true, `${canary} in a file`]);
  await phone.answer(card, { option: 'the red one' });

  // Revoked, nobody reaches the thread any more, the same phone paired anew included.
  await cli.change('POST', `/devices/${phone.id}/revoke`);
  const anew = await add('phone');
  await assert.rejects(anew.call('GET', `/threads/${thread}/events`), { code: 'not_found' });
});

test('thread.private_to: what a device may see is asked for each row, never from a list of all that is hidden', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  for (let i = 0; i < 300; i++) g.thread({ privateTo: phone.id });
  const hidden = g.thread({ privateTo: phone.id });
  const open = g.thread();
  let loaded = 0;
  g.host.store.readTx((r) => {
    const counted = {
      prepare(sql: string): Statement {
        const s = r.prepare(sql);
        const count = <T>(rows: T, n: number): T => ((loaded += n), rows);
        return {
          run: (p) => s.run(p),
          get: (p) => count(s.get(p), 1),
          all: (p) => ((rows) => count(rows, rows.length))(s.all(p)),
        };
      },
    };
    const seen = new Visibility(counted, mac.id);
    assert.deepEqual([seen.all, seen.thread(hidden), seen.thread(open)], [false, false, true]);
    assert.equal(new Visibility(counted, phone.id).thread(hidden), true);
  });
  assert.ok(loaded <= 5, `${loaded} rows`);
});
