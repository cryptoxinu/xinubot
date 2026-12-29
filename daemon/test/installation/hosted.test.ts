import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { type HelperMethod, type JsonObject, ROUTES, type RouteId } from '@xinu/proto';
import { helperMethods } from '@xinu/proto/validators';
import { beforeNotice } from '../../src/installation/notice.ts';
import { BUSY } from '../../src/installation/level.ts';
import { closedBy, goesOn } from '../../src/engine/background.ts';
import { refusedInHosted } from '../../src/installation/offered.ts';
import { signNotice } from '../support/hosted.ts';
import { until } from '../support/model-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const HOST = 'Robin';
const view = (d: WholeDaemon): Promise<JsonObject> => d.phone.call('GET', '/installation');
const answer = { events: [{ text: 'It is noted.' }, { stop: 'end' as const }] };

test('registry.own_untouched: without a record the installation is the own one of the person at this Mac, and nothing applies', async (t) => {
  const d = await wholeDaemon(t, [answer]);
  const own = await view(d);
  assert.deepEqual(
    [own['hosted'], own['notice'], own['operatorName'], own['level']],
    [false, 'none', undefined, undefined],
  );
  assert.equal(await d.ask(await d.thread(), 'hello'), 'succeeded');
  const place = d.host.port('installation');
  assert.ok(place.offered('desktop') && place.offered('guest'));
  // Neither the level nor the acts of an operator are asked for, and nothing is written about it.
  const asked = d.mac.calls.map((c) => c.method);
  for (const m of ['system.level', 'system.operator_acts', 'system.installation_report'])
    assert.ok(!asked.includes(m), m);
  await assert.rejects(signNotice(d.phone, HOST), { code: 'unsupported' });
  await assert.rejects(d.phone.call('GET', '/backup/relay'), { code: 'unsupported' });
});

test('registry.fail_closed: a record that Xinu Host cannot read ends the start', async (t) => {
  const broken = { error: 'tool_failed' as const };
  await assert.rejects(wholeDaemon(t, [], { fixtures: { 'system.record': broken } }));
});

test('notice.list: before the person has signed, only the listed routes answer, and no body, stream or job gets past', async (t) => {
  const d = await wholeDaemon(t, [], { hosted: { operatorName: HOST, isUnsigned: true } });
  const { phone } = d;
  const refused: string[] = [];
  for (const id of Object.keys(ROUTES) as RouteId[]) {
    const { auth } = ROUTES[id];
    const [method = '', path = ''] = id.split(' ');
    if (method === 'WS' || auth === 'none') continue;
    const real = path.replaceAll(/\{\w+\}/g, 'x');
    const said = await phone.raw(method, real, method === 'GET' ? null : {});
    if (said.body['code'] === 'notice_pending') refused.push(id);
    else assert.ok(beforeNotice(id), `${id} answered ${said.status} ${JSON.stringify(said.body)}`);
  }
  const device = (Object.keys(ROUTES) as RouteId[]).filter(
    (id) => ROUTES[id].auth !== 'none' && !id.startsWith('WS '),
  );
  // Of another device than the one that asks, also the way out is closed.
  assert.ok(refused.includes('POST /devices/{id}/revoke'));
  const open = device.filter((id) => beforeNotice(id) && id !== 'POST /devices/{id}/revoke');
  assert.equal(refused.length, device.length - open.length);

  // A file is refused before a byte of it is kept.
  const file = await phone.raw('POST', '/blobs', randomBytes(1000));
  assert.equal(file.body['code'], 'notice_pending');
  assert.equal(d.rows('SELECT count(*) AS n FROM blobs')[0]?.['n'], 0);
  await assert.rejects(phone.resume());

  // Health says how each part is, and no more.
  const { components, dates } = await phone.call('GET', '/health');
  assert.deepEqual(dates, []);
  for (const c of components as JsonObject[]) assert.deepEqual(Object.keys(c).sort(), ['component', 'state']);
  assert.equal((await phone.change('POST', '/pause'))['paused'], true);

  // Nothing begins by itself, not even what a pause lets go on.
  assert.equal(
    d.store.readTx((r) => closedBy(d.host, r)),
    'notice',
  );
  assert.equal(goesOn('policy.upkeep', 'notice'), false);
});

test('notice.words_from_app: only a signature for this computer, this name and words that are new enough opens it', async (t) => {
  const d = await wholeDaemon(t, [answer], { hosted: { operatorName: HOST, isUnsigned: true } });
  const { phone } = d;
  assert.equal((await view(d))['notice'], 'pending');
  await assert.rejects(signNotice(phone, 'Somebody else'), { code: 'approval_mismatch' });
  await assert.rejects(signNotice(phone, HOST, { daemonKeyHash: 'x'.repeat(43) }), {
    code: 'approval_mismatch',
  });
  await assert.rejects(signNotice(phone, HOST, { textDigest: 'words' }), { code: 'invalid_argument' });
  assert.equal((await view(d))['notice'], 'pending');

  const signed = await signNotice(phone, HOST);
  assert.deepEqual([signed['notice'], signed['operatorName'], signed['level']], ['signed', HOST, 'green']);
  assert.equal(d.rows("SELECT count(*) AS n FROM audit_log WHERE kind = 'notice.signed'")[0]?.['n'], 1);
  assert.equal(await d.ask(await d.thread(), 'hello'), 'succeeded');
  // Words from before a change that matters hold no more, whoever signed them.
  const old = "UPDATE meta SET value = json_set(value, '$.version', 0) WHERE key = 'hosted_notice'";
  d.store.tx((tx) => tx.prepare(old).run());
  await assert.rejects(d.phone.call('GET', '/bots'), { code: 'notice_pending' });
  await signNotice(phone, HOST);
  // The operator reads the status file, so what goes there says nothing of the person.
  await until('the report', () => d.mac.report?.fresh === false);
  const known = ['actsWritten', 'daemonKeyHash', 'fresh', 'installId'];
  assert.deepEqual(Object.keys(d.mac.report ?? {}).sort(), known);
});

test('notice.ends: under another name of the operator the notice is to be signed again', async (t) => {
  const d = await wholeDaemon(t, [], { hosted: { operatorName: HOST } });
  assert.equal((await view(d))['notice'], 'signed');
  await d.stop();
  const next = await wholeDaemon(t, [], {
    ...{ again: { root: d.root }, hosted: { operatorName: 'Kim' }, phoneKeys: d.phone as never },
  });
  assert.equal(next.host.port('installation').notice(), 'pending');
});

test('level.gives_way, chat.answers_at_red: at red the owner is answered, the thread says why the rest waits, once', async (t) => {
  const d = await wholeDaemon(t, [answer, answer, answer], { hosted: { operatorName: HOST } });
  const thread = await d.thread();
  const place = d.host.port('installation');
  const said = (): number =>
    d.rows("SELECT body FROM cards WHERE kind = 'notice'").filter((c) => String(c['body']).includes(BUSY))
      .length;
  const say = async (level: typeof d.mac.level): Promise<void> => {
    d.mac.level = level;
    await d.mac.call('daemon.installation_changed', {});
    await until(`the level ${String(level)}`, () => place.level() === (level ?? 'red'));
  };
  const closed = (): unknown => d.store.readTx((r) => closedBy(d.host, r));
  assert.equal(closed(), null);
  await say('amber');
  assert.deepEqual([closed(), d.host.port('bigPieces').level, said()], ['mac', 'tight', 1]);
  // level.unreadable_is_red
  await say(null);
  assert.deepEqual([closed(), d.host.port('bigPieces').level, said()], ['mac', 'short', 2]);
  assert.equal(await d.ask(thread, 'are you there?'), 'succeeded');
  await say('green');
  assert.deepEqual([closed(), d.host.port('bigPieces').level, said()], [null, 'calm', 2]);
});

test('acts.once: each act of the operator is one row of the record and one notice, also after it was told twice', async (t) => {
  const d = await wholeDaemon(t, [answer], { hosted: { operatorName: HOST } });
  await d.thread();
  const told = async (n: number): Promise<void> => {
    await d.mac.call('daemon.installation_changed', {});
    await until('the acts', () => d.mac.report?.actsWritten === n);
  };
  const count = (kind: string): unknown =>
    d.rows('SELECT count(*) AS n FROM audit_log WHERE kind = ?', kind)[0]?.['n'];
  d.mac.operatorActs = [
    { n: 1, kind: 'stopped', askedAt: 1000, appliedAt: 1001 },
    { n: 2, kind: 'started', askedAt: 2000, appliedAt: 2001 },
    { n: 3, kind: 'limits', askedAt: 3000 },
  ];
  await told(2);
  assert.deepEqual(
    [count('operator.stopped'), count('operator.started'), count('operator.limits')],
    [1, 1, 0],
  );
  d.mac.operatorActs[2] = { n: 3, kind: 'limits', askedAt: 3000, appliedAt: 3001 };
  await told(3);
  await told(3);
  assert.deepEqual([count('operator.stopped'), count('operator.limits')], [1, 1]);
  const acts = (await view(d))['operatorActs'] as JsonObject[];
  assert.deepEqual(
    acts.map((a) => a['kind']),
    ['stopped', 'started', 'limits'],
  );
});

test('removing.ends_accounts: while it is removed every account goes, and only then the operator hears that it is over', async (t) => {
  const d = await wholeDaemon(t, [], { hosted: { operatorName: HOST } });
  const accounts = (): number => d.rows('SELECT id FROM accounts').length;
  await until('the report', () => d.mac.report !== null);
  assert.ok(accounts() > 0);
  assert.equal(d.mac.report?.ended, undefined);
  d.mac.operatorActs = [{ n: 1, kind: 'removing', askedAt: 1000 }];
  await d.mac.call('daemon.installation_changed', {});
  await until('all accounts are gone', () => accounts() === 0);
  await d.mac.call('daemon.installation_changed', {});
  await until('the last word', () => d.mac.report?.ended === true);
});

test('removing.without_connections: when no service can be told, the operator still hears how it is, and not that it is over', async (t) => {
  const d = await wholeDaemon(t, [], { hosted: { operatorName: HOST }, without: ['connections'] });
  await until('the report', () => d.mac.report !== null);
  assert.ok(d.rows('SELECT id FROM accounts').length > 0);
  d.mac.operatorActs = [{ n: 1, kind: 'removing', askedAt: 1000 }];
  await d.mac.call('daemon.installation_changed', {});
  await until('the act is reported', () => d.mac.report?.actsWritten === 1);
  assert.equal(d.mac.report?.ended, undefined);
});

test('hosted.unsupported: what a computer of another person does not give is not even asked for', async (t) => {
  const d = await wholeDaemon(t, [], { hosted: { operatorName: HOST } });
  const helper = d.host.port('helper');
  const before = d.mac.calls.length;
  for (const m of Object.keys(helperMethods) as HelperMethod[]) {
    if (helperMethods[m].from !== 'daemon' || !refusedInHosted(m)) continue;
    // Refused before its arguments are looked at, so none is needed here.
    await assert.rejects(helper.call(m, {} as never), { code: 'unsupported' }, m);
  }
  assert.ok(refusedInHosted('system.file_find') && !refusedInHosted('system.file_place'));
  // The house and the network of whoever runs the computer.
  for (const m of ['house.start', 'house.stop', 'system.network_mark'] as const)
    assert.ok(refusedInHosted(m), m);
  assert.equal(d.mac.calls.length, before);
  const place = d.host.port('installation');
  for (const what of [
    'desktop',
    'apple',
    'files',
    'host_approval',
    'node',
    'container',
    'guest',
    'local_model',
    'house',
  ] as const)
    assert.equal(place.offered(what), false, what);
});
