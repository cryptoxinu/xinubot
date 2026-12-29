import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeIs } from '../support/temp-store.ts';
import { until } from '../support/model-lab.ts';
import { signed } from '../support/engine-start.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import {
  FILES,
  type FakeNode,
  HOUSE,
  failed,
  houseKey,
  markOf,
  nodeOf,
  nodes,
  pairs,
  signs,
  signsHouse,
} from './fake-node.ts';

// The daemon as it ships, with real sockets. Xinu Host on the further Mac is played.

const OPEN = { helpers: true as const };
const isOnline = (d: WholeDaemon, n: FakeNode): boolean =>
  d.store.readTx((r) => d.host.port('nodes').list(r)).some((x) => x.id === n.device.id && x.online);
/** The daemon has heard in which network that Mac is. */
const stands = (d: WholeDaemon, n: FakeNode, network = n.network ?? ''): boolean => {
  const { seen } = d.host.port('nodes').hostOf(n.device.id);
  return seen !== null && seen !== 'unknown' && seen.mark === markOf(network);
};

test('daemon.nodes: while the switch is off no further Mac pairs, and the page says so', async (t) => {
  const d = await wholeDaemon(t, []);
  await assert.rejects(pairs(t, d), codeIs('unsupported'));
  assert.deepEqual(await nodes(d), { open: false, nodes: [] });
  assert.deepEqual(d.rows("SELECT id FROM devices WHERE kind = 'node'"), []);
});

test('node_pairing: one code and one signature let a Mac in, which may do nothing until that is chosen', async (t) => {
  const d = await wholeDaemon(t, [], OPEN);
  const laptop = await pairs(t, d, { network: 'the lake' });
  const { id } = laptop.device;
  assert.deepEqual(await nodeOf(d, laptop).then((n) => [n.name, n.online]), ['The laptop', false]);

  await laptop.comes();
  await until('it has said where it is', () => stands(d, laptop));
  const seen = await nodeOf(d, laptop);
  assert.deepEqual(
    [seen.online, seen.canHouse, seen.here, seen.house],
    [true, true, markOf('the lake'), undefined],
  );
  assert.match(seen.line, /may do nothing yet/);
  const port = d.host.port('nodes');
  await assert.rejects(port.hostOf(id).start(markOf('the lake')), codeIs('policy_blocked'));
  await assert.rejects(port.files.folders(id), codeIs('policy_blocked'));
  assert.equal(laptop.asked.includes('node.house_start'), false);
  assert.equal(laptop.asked.includes('node.file_folders'), false);

  // It says every few seconds where it is, so that a dead line is noticed. Only another place is news.
  let news = 0;
  port.onChange(() => (news += 1));
  await laptop.says('node.house_moved', laptop.seen());
  assert.equal(news, 0);
  await laptop.says('node.house_moved', {});
  assert.equal(news, 1);
});

test('node_role_limits: a further Mac approves nothing, and no route of the owner is open to it', async (t) => {
  const d = await wholeDaemon(t, [], OPEN);
  const posing = d.clients.device('node');
  posing.daemonPub = d.phone.daemonPub;
  await assert.rejects(d.phone.enrol(posing.offer({ approve: true })), codeIs('invalid_argument'));
  await assert.rejects(d.phone.enrol(posing.offer({ hostInstalled: true })), codeIs('invalid_argument'));

  const { device } = await pairs(t, d);
  const thread = await d.thread();
  for (const [method, path] of [
    ['GET', '/house'],
    ['GET', '/nodes'],
    ['GET', '/snapshot'],
    ['GET', '/devices'],
    ['POST', '/house/act'],
    ['POST', '/policy/pending'],
    ['POST', `/threads/${thread}/messages`],
  ] as const) {
    const { status } = await device.raw(method, path, method === 'POST' ? {} : null);
    assert.ok(status === 401 || status === 403, `${method} ${path} said ${status}`);
  }
  await assert.rejects(device.connect({ path: '/stream' }), codeIs('policy_blocked'));
  assert.equal(d.rows('SELECT id FROM messages').length, 0);
  // And no phone poses as a Mac that helps.
  await assert.rejects(d.phone.connect({ path: '/node', after: 0 }), codeIs('policy_blocked'));
});

test('node_pairing: a fourth Mac is refused, and there is room again once one has gone', async (t) => {
  const d = await wholeDaemon(t, [], OPEN);
  const all = [];
  for (const name of ['One', 'Two', 'Three']) all.push(await pairs(t, d, { name }));
  await assert.rejects(pairs(t, d, { name: 'Four' }), codeIs('conflict'));
  await d.phone.change('POST', `/devices/${all[0]?.device.id}/revoke`);
  await pairs(t, d, { name: 'Four' });
  assert.deepEqual((await nodes(d)).nodes.map((n) => n.name).sort(), ['Four', 'Three', 'Two']);
});

test('namespace_needs_face_id: the Mac moved while the owner was reading the question', async (t) => {
  const d = await wholeDaemon(t, [], OPEN);
  const laptop = await pairs(t, d, { network: 'the lake' });
  await laptop.comes();
  await until('seen', () => stands(d, laptop));
  await assert.rejects(
    signs(d, houseKey(laptop), { v: 1, name: 'Lake house', mark: markOf('the lake') }, async () => {
      await laptop.moves('a hotel');
      await until('moved', () => stands(d, laptop));
    }),
    codeIs('conflict'),
  );
  assert.equal((await nodeOf(d, laptop)).house, undefined);
});

test('namespace_needs_face_id: only the house in which the Mac stands is signed, once, and taking it back needs nothing', async (t) => {
  const d = await wholeDaemon(t, [], OPEN);
  const laptop = await pairs(t, d, { network: 'the lake' });
  const value = (network: string, name = 'Lake house') => ({ v: 1, name, mark: markOf(network) });
  // It is away: nobody can say where it stands.
  await assert.rejects(signsHouse(d, laptop, 'Lake house'), codeIs('node_offline'));
  await laptop.comes();
  await until('it is there', () => stands(d, laptop));
  await assert.rejects(signs(d, houseKey(laptop), value('elsewhere')), codeIs('conflict'));
  await assert.rejects(signs(d, houseKey(laptop), value('the lake', 'Home')), codeIs('invalid_argument'));
  await assert.rejects(signs(d, `node:${laptop.device.id}:ns:files`, { v: 1 }), codeIs('invalid_argument'));

  const diff = await signsHouse(d, laptop, 'Lake house');
  assert.match(diff, /The laptop/);
  assert.match(diff, /Lake house/);
  assert.equal((await nodeOf(d, laptop)).house?.name, 'Lake house');

  // A second Mac cannot stand for the same house, and no other house has its name.
  const other = await pairs(t, d, { name: 'The other', network: 'the lake' });
  assert.notEqual(laptop.mark('the lake'), other.mark('the lake'));
  await other.comes();
  assert.equal(laptop.mark('the lake'), other.mark('the lake'));
  await until('it is there', () => stands(d, other));
  await assert.rejects(signsHouse(d, other, 'Cabin'), codeIs('invalid_argument'));
  await other.moves('the city');
  await until('it has moved', () => stands(d, other, 'the city'));
  await assert.rejects(signsHouse(d, other, 'lake HOUSE'), codeIs('invalid_argument'));

  await signs(d, houseKey(laptop), null);
  assert.equal((await nodeOf(d, laptop)).house, undefined);
});

test('three_gates, wrong_machine: files need the signature of the owner, the switch of that Mac and that Mac itself', async (t) => {
  const d = await wholeDaemon(t, [], OPEN);
  const [laptop, other] = [await pairs(t, d), await pairs(t, d, { name: 'The other' })];
  await other.comes();
  const { files } = d.host.port('nodes');
  const { id } = laptop.device;
  const key = `node:${id}:ns:files`;
  const refused = (code: string): Promise<void> => assert.rejects(files.folders(id), codeIs(code));
  await refused('policy_blocked');
  // A row that nobody signed counts for nothing. No version of ours lets this one be signed, so the test signs it.
  d.store.tx((x) =>
    x
      .prepare(
        `INSERT INTO policy_items (id, kind, key, value, state, created_at)
         VALUES ('pol_of_nobody', 'thing_setting', ?, '{"v":1}', 'in_force', 1)`,
      )
      .run([key]),
  );
  await refused('policy_blocked');
  d.store.tx((x) => {
    x.prepare("DELETE FROM policy_items WHERE id = 'pol_of_nobody'").run([]);
    signed(x, { kind: 'thing_setting', key, value: { v: 1 }, at: Date.now() });
  });
  await refused('node_offline');
  await laptop.comes();
  await until('it is there', () => isOnline(d, laptop));
  await refused('permission_missing');

  laptop.namespaces = [HOUSE, FILES];
  laptop.answers.set('node.file_folders', () => ({ result: { folders: [{ id: 'f1', name: 'Papers' }] } }));
  await laptop.goes();
  await until('it is away', () => !isOnline(d, laptop));
  await laptop.comes();
  await until('it is back', () => isOnline(d, laptop));
  assert.deepEqual(await files.folders(id), [{ id: 'f1', name: 'Papers' }]);
  assert.deepEqual(
    d.store.readTx((r) => files.macs(r)).map((m) => m.id),
    [id],
  );

  // What it says in another form is no answer, and the words of its refusal are not passed on.
  laptop.answers.set('node.file_folders', () => ({ result: { folders: 'all of them' } }));
  await refused('tool_failed');
  laptop.answers.set('node.file_read', () => failed('conflict'));
  await assert.rejects(
    files.read(id, { folder: 'f1', path: 'a.txt', offset: 0, length: 10 }),
    (e: Error) => codeIs('conflict')(e) && !e.message.includes('no '),
  );

  // It goes in the middle of a call: that call fails, and is not made again when the Mac is back.
  laptop.answers.set('node.file_find', () => new Promise(() => undefined));
  const finds = files.find(id, { folder: 'f1', words: ['lease'], limit: 5 });
  finds.catch(() => undefined);
  await until('it was asked', () => laptop.asked.includes('node.file_find'));
  await laptop.goes();
  await assert.rejects(finds, codeIs('node_offline'));
  await laptop.comes();
  await until('it is back', () => isOnline(d, laptop));
  assert.equal(laptop.asked.filter((m) => m === 'node.file_find').length, 1);
  assert.equal(
    other.asked.some((m) => m.startsWith('node.file_')),
    false,
  );
});

test('revocation: a Mac that is removed loses its line at once, and what was signed for it', async (t) => {
  const d = await wholeDaemon(t, [], OPEN);
  const laptop = await pairs(t, d, { network: 'the lake' });
  await laptop.comes();
  await until('it is there', () => stands(d, laptop));
  await signsHouse(d, laptop, 'Lake house');
  await d.phone.change('POST', `/devices/${laptop.device.id}/revoke`);
  await until('its line has ended', () => laptop.device.closed !== null, 5_000);
  assert.deepEqual((await nodes(d)).nodes, []);
  assert.deepEqual(
    d.rows("SELECT key FROM policy_items WHERE key LIKE 'node:%' AND state = 'in_force' AND value <> 'null'"),
    [],
  );
  assert.deepEqual(d.rows('SELECT id FROM house_homes'), []);
  await assert.rejects(laptop.device.connect({ path: '/node', after: 0 }));
});

test('daemon.nodes: a line that comes back takes the place of the old one, and one that says nonsense ends', async (t) => {
  const d = await wholeDaemon(t, [], OPEN);
  const laptop = await pairs(t, d, { network: 'the lake' });
  await laptop.comes();
  const old = laptop.device.ws;
  await laptop.comes();
  await until('the old line has ended', () => old?.readyState === 3);
  assert.equal((await nodeOf(d, laptop)).online, true);
  // It has no other word than its four.
  const said = await laptop.says('daemon.device_revoke', { deviceId: d.phone.id });
  assert.equal((said['error'] as { data: { code: string } }).data.code, 'unsupported');
  laptop.namespaces = [{ ...HOUSE, switchOn: false }];
  await laptop.goes();
  await until('it is away', () => !isOnline(d, laptop));
  await laptop.comes();
  await until('it is back', () => isOnline(d, laptop));
  const seen = await nodeOf(d, laptop);
  assert.deepEqual([seen.canHouse, /switch for the house is off/.test(seen.line)], [false, true]);
  laptop.answers.set('node.capabilities', () => failed('tool_failed'));
  await laptop.goes();
  await laptop.comes();
  await until('a Mac that cannot say what it can do is let go', () => laptop.device.closed !== null);
});
