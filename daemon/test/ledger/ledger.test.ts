import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import type { CardRecord, NoticeCard } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { putMeta } from '../../src/backup/claim.ts';
import { isClosedSpace } from '../../src/engine/registry.ts';
import { proofHolds } from '../../src/gateway/identity.ts';
import { type IdentityKey, noticeActs } from '../../src/gateway/ports.ts';
import { idOf, proofBodyOf } from '../../src/ledger/entries.ts';
import { spacesOf } from '../../src/ledger/open-lines.ts';
import { identityOf } from '../support/fake-gateway.ts';
import { rest } from '../support/engine-start.ts';
import { type LedgerLab, LedgerPlace, ledgerLab } from '../support/ledger-lab.ts';
import { reply, send } from '../fakes/fixture-tools.ts';

const TOMB = (n: number): string => `tmb_${String(n).padStart(26, '0')}`;
const HOST = 'mac_approval_on_host';

/** Switches approving at the host off, as the confirmed change of the owner does it (L06). */
const hostOff = (x: LedgerLab): void =>
  x.p.tx((t) => {
    t.prepare("DELETE FROM policy_items WHERE key = ? AND state = 'in_force'").run([HOST]);
    x.ledger.hostApprovalOff(t, HOST);
  });
/** Until the answer is called, the purger cannot do what the owner had forgotten. */
function forgetFails(x: LedgerLab): () => void {
  const proto = Object.getPrototypeOf(x.purger) as { reapply: (e: { kind: string }) => Promise<unknown> };
  const { reapply } = proto;
  proto.reapply = function (e) {
    return e.kind === 'forget'
      ? Promise.reject(new TypeError('it has no keyDigests'))
      : reapply.call(this, e);
  };
  return () => void (proto.reapply = reapply);
}
const isPaused = (x: LedgerLab): boolean => x.meta('paused') === '1';

test('ledger.order: a line is on the disk before anything goes, with a proof, and one act gives one line', async (t) => {
  const x = await ledgerLab(t);
  const message = x.message('the secret of the pantry');
  const seen: { lines: number; blocks: string; halted: boolean }[] = [];
  const halt = x.backups.halt.bind(x.backups);
  x.backups.halt = async () => {
    seen.push({ lines: x.lines().length, blocks: x.blocks(message), halted: true });
    await halt();
  };
  await x.purger.purge(TOMB(1), [message]);
  assert.equal(seen.length, 1, 'a backup that is under way is stopped and wiped before anything goes');
  assert.equal(seen[0]?.lines, 1);
  assert.match(String(seen[0]?.blocks), /pantry/);
  assert.equal(x.blocks(message), '[]');

  const [a, b] = [x.p.device('one'), x.p.device('two')];
  x.p.port('devices').dropApproval(a.deviceId, a.keyId, 'owner');
  x.p.port('devices').revoke(b.deviceId, 'owner');
  x.p.port('devices').revoke(b.deviceId, 'owner');
  const [first] = x.purger.entries();
  assert.ok(first?.kind === 'purge');
  assert.equal(await x.ledger.append({ ...first }), 1, 'a repeat gives the same number');
  assert.deepEqual(
    x.lines().map((l) => [l.n, l.kind]),
    [
      [1, 'purge'],
      [2, 'key'],
      [3, 'device'],
    ],
  );
  const key = x.p.port('identity').publicKey();
  for (const l of x.lines()) {
    const body = proofBodyOf(l);
    assert.ok(body !== null && l.proof !== undefined && proofHolds(body, l.proof, [key]), l.kind);
    assert.deepEqual(x.ledger.proof(body.id), l.proof);
  }
  assert.equal(x.meta('ledger_n'), '3');
  assert.deepEqual([x.ledger.revoked(b.deviceId, ''), x.ledger.revoked('', a.keyId)], [true, true]);
  assert.equal(x.ledger.revoked(a.deviceId, b.deviceId.slice(1)), false);
  const { proof } = x.p.events('device.changed').at(-1) as { proof: unknown };
  assert.deepEqual(proof, x.ledger.proof(b.deviceId), 'the event carries the word of the line');
  await x.p.crash();
  assert.deepEqual(x.purger.again, [], 'a usual start has nothing to do again');
  assert.equal(x.lines().length, 3);
});

test('ledger.order: a transaction that is undone leaves its line, and then the change is made', async (t) => {
  const x = await ledgerLab(t);
  const d = x.p.device('one');
  assert.throws(
    () =>
      x.p.tx((tx) => {
        tx.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([d.deviceId]);
        x.ledger.deviceRevoked(tx, d.deviceId, [d.keyId]);
        throw new Error('the disk is full');
      }),
    /full/,
  );
  await rest();
  assert.equal(x.deviceState(d.deviceId), 'revoked');
  assert.equal(x.keyState(d.keyId), 'retired');
  assert.equal(x.lines().length, 1);
  assert.equal(x.meta('ledger_n'), '1');
});

test('ledger.own_purge: a part that purges by itself has its line in the same transaction, and its work is done when that is undone', async (t) => {
  const x = await ledgerLab(t);
  const again: string[] = [];
  x.ledger.onPurged('itm_', {
    entries: () => [],
    again: (_, e, line) => void again.push(`${e.tombstoneId} ${e.refs.join()} ${line.n}`),
  });
  x.p.tx((tx) => {
    const { n, proof } = x.ledger.purged(tx, TOMB(1), ['itm_1']);
    assert.deepEqual([n, x.lines().length], [1, 1], 'on the disk before anything goes');
    assert.deepEqual(proof, x.ledger.proof(TOMB(1)));
  });
  await rest();
  assert.ok(x.backups.told.includes('halt'), 'no plain copy of it stays');
  assert.deepEqual([again, x.meta('ledger_n')], [[], '1']);
  assert.throws(
    () =>
      x.p.tx((tx) => {
        x.ledger.purged(tx, TOMB(2), ['itm_2']);
        throw new Error('the disk is full');
      }),
    /full/,
  );
  await rest();
  assert.deepEqual([again, x.meta('ledger_n')], [[`${TOMB(2)} itm_2 2`], '2']);
  assert.deepEqual(x.purger.again, [], 'the purger of memory is not asked');
});

test('ledger.no_content: no text, name or reason is in any byte of it', async (t) => {
  const x = await ledgerLab(t);
  const message = x.message('canary-text');
  const d = x.p.device('one');
  x.p.tx((tx) => tx.prepare("UPDATE devices SET name = 'canary-name' WHERE id = ?").run([d.deviceId]));
  await x.purger.purge(TOMB(1), [message]);
  await x.purger.forget(TOMB(2), [message]);
  x.p.port('devices').revoke(d.deviceId, 'canary-reason');
  assert.doesNotMatch(readFileSync(x.path, 'utf8'), /canary/);
  assert.equal(x.lines().length, 3);
});

test('ledger.first_start: a ledger that never was is built from the database, without a pause', async (t) => {
  const x = await ledgerLab(t);
  const [a, b] = [x.p.device('one'), x.p.device('two')];
  const message = x.message('gone');
  await x.purger.purge(TOMB(1), [message], x.p.clock.now());
  await x.p.clock.advance(10);
  x.p.port('devices').dropApproval(a.deviceId, a.keyId, 'owner');
  await x.p.clock.advance(10);
  x.p.port('devices').revoke(b.deviceId, 'owner');
  const before = x.lines();
  await x.p.crash((db) => {
    db.exec("DELETE FROM meta WHERE key LIKE 'ledger_%'");
    rmSync(x.path);
  });
  const strip = (l: object): object => ({ ...l, prev: '', proof: '' });
  assert.deepEqual(x.lines().map(strip), before.map(strip));
  assert.equal(isPaused(x), false);
  assert.equal(x.ledger.state(), 'ok');
  assert.deepEqual([x.meta('ledger_n'), x.ledger.head()], ['3', 3]);
  assert.equal(x.meta('ledger_rebuilt'), null, 'nothing was lost, so old sets may go as ever');
});

test('ledger.unusable: a row that makes no line keeps the daemon neither down nor paused, and the others stand', async (t) => {
  const x = await ledgerLab(t);
  await x.purger.purge(TOMB(1), [x.message('gone')], x.p.clock.now());
  await x.p.crash((db) => {
    db.prepare("INSERT INTO meta (key, value, created_at) VALUES ('fake_tomb:0', ?, 0)").run(
      JSON.stringify({ v: 1, kind: 'forget', tombstoneId: TOMB(2), at: 1 }),
    );
    db.exec("DELETE FROM meta WHERE key LIKE 'ledger_%'");
    rmSync(x.path);
  });
  const ids = (): string[] => x.lines().map(idOf);
  assert.deepEqual(ids(), [TOMB(1)], 'also where the whole file is made again');
  await x.p.crash(() => undefined);
  assert.deepEqual(
    [ids(), x.ledger.state(), isPaused(x)],
    [[TOMB(1)], 'ok', false],
    'and where a line is only added',
  );
});

test('ledger.union: a torn end, a shortened, a changed and a lost file all heal, and no number is used twice', async (t) => {
  const x = await ledgerLab(t);
  const messages = [1, 2, 3].map((n) => x.message(`text ${n}`));
  for (const [i, m] of messages.entries()) await x.purger.purge(TOMB(i + 1), [m], x.p.clock.now() + i);
  const whole = readFileSync(x.path, 'utf8');
  const ids = (): string[] => x.ledger.purges().map((p) => `${p.n} ${p.id}`);
  const all = ids();

  await x.p.crash(() => appendFileSync(x.path, '{"n":4,"prev":"ab'));
  assert.deepEqual([ids(), isPaused(x)], [all, false], 'a torn end was never told to anybody');
  assert.equal(readFileSync(x.path, 'utf8'), whole);
  assert.equal(x.meta('ledger_rebuilt'), null);

  const damage: [string, () => void, string[]][] = [
    [
      'shortened',
      () => writeFileSync(x.path, `${whole.split('\n').slice(0, 2).join('\n')}\n`),
      [...all.slice(0, 2), `4 ${TOMB(3)}`],
    ],
    [
      'a byte changed in an id of the second line',
      () => writeFileSync(x.path, whole.replace(`"${TOMB(2)}"`, `"${TOMB(9)}"`)),
      [`1 ${TOMB(1)}`, `3 ${TOMB(3)}`, `4 ${TOMB(2)}`],
    ],
    ['lost', () => rmSync(x.path), [1, 2, 3].map((n) => `${n + 3} ${TOMB(n)}`)],
  ];
  for (const [name, spoil, wanted] of damage) {
    await x.p.crash((db) => {
      db.exec("UPDATE meta SET value = '0' WHERE key = 'paused'");
      db.exec("UPDATE meta SET value = '3' WHERE key = 'ledger_n'");
      db.exec("DELETE FROM meta WHERE key = 'ledger_rebuilt'");
      writeFileSync(x.path, whole);
      spoil();
    });
    assert.deepEqual(ids(), wanted, name);
    assert.equal(isPaused(x), true, `${name}: the owner looks first`);
    assert.equal(x.ledger.state(), 'corrupt');
    assert.equal(x.meta('ledger_rebuilt'), '2', `${name}: the next two runs remove no set`);
    assert.equal(x.purger.again.length, 3, `${name}: all of it is done again`);
    await x.ledger.exchange(new LedgerPlace().place);
    assert.equal(x.ledger.state(), 'ok');
  }
});

test('ledger.union: a broken file of which nothing is left takes the next line, and no number comes twice', async (t) => {
  const x = await ledgerLab(t);
  await x.p.crash((db) => {
    db.exec(
      "INSERT INTO meta (key, value, created_at) VALUES ('ledger_n', '3', 0) ON CONFLICT (key) DO UPDATE SET value = '3'",
    );
    writeFileSync(x.path, '{"n":1,"prev":"of nothing"}\n', { mode: 0o600 });
  });
  assert.equal(readFileSync(x.path, 'utf8'), '', 'no line of it can be read');
  // Another start before the first new line.
  await x.p.crash();
  const phone = x.p.device('phone');
  x.p.port('devices').revoke(phone.deviceId, 'owner');
  assert.equal(x.ledger.head(), 4, 'a set of the backup knows the first three');
  const [line] = x.ledger.since(0, 9, 9);
  assert.ok(line !== undefined);
  const { kind, id, refs, proof } = line;
  assert.deepEqual([kind, id], ['device', phone.deviceId]);
  assert.ok(proofHolds({ v: 1, kind, id, refs }, proof, [x.p.port('identity').publicKey()]));
  await x.p.crash();
  assert.deepEqual([x.ledger.state(), x.ledger.head()], ['ok', 4]);
});

test('ledger.union: the copy at the destination and the file each give what the other lacks', async (t) => {
  const x = await ledgerLab(t);
  const [m1, m2] = [x.message('one'), x.message('two')];
  const back = await x.snapshot();
  const d = x.p.device('lost');
  const back2 = await x.snapshot();
  await x.purger.purge(TOMB(1), [m1]);
  x.p.port('devices').revoke(d.deviceId, 'owner');
  const there = new LedgerPlace();
  await x.ledger.exchange(there.place);
  const copy = String(there.text);
  await x.ledger.exchange(there.place);
  assert.equal(there.puts, 1, 'what is the same is not written again');

  // The file and the database are of the time before, so nothing here knows.
  rmSync(x.path);
  await back2();
  assert.equal(x.deviceState(d.deviceId), 'enrolled');
  await x.purger.purge(TOMB(2), [m2]);
  await x.ledger.exchange(there.place);
  assert.deepEqual([x.blocks(m1), x.blocks(m2)], ['[]', '[]']);
  assert.equal(x.deviceState(d.deviceId), 'revoked');
  assert.equal(x.meta('ledger_n'), '3');
  const [head, ...lines] = String(there.text).trim().split('\n');
  assert.deepEqual(JSON.parse(String(head)), { v: 1, keys: [x.p.port('identity').publicKey()] });
  assert.equal(lines.length, 3);

  // A line on what this database never knew still counts.
  rmSync(x.path);
  await back();
  there.text = copy;
  await x.ledger.exchange(there.place);
  assert.equal(x.deviceState(d.deviceId), 'none');
  assert.equal(x.ledger.revoked(d.deviceId, ''), true);

  for (const bad of ['', 'no json', '{"v":1}', `{"v":1,"keys":[]}\n{"n":1}`]) {
    there.text = bad;
    await x.ledger.exchange(there.place);
    assert.equal(String(there.text).trim().split('\n').length, 3, 'ours is written over what is damaged');
  }
  there.text = '{"v":2,"keys":[]}';
  await assert.rejects(x.ledger.exchange(there.place), /newer/);
  assert.equal(there.text, '{"v":2,"keys":[]}', 'and never over what a newer version wrote');
});

test('ledger.replay: in the order of the lines, and only what the database lacks', async (t) => {
  const x = await ledgerLab(t);
  const [m1, m2] = [x.message('one'), x.message('two')];
  await x.purger.purge(TOMB(1), [m1]);
  const back = await x.snapshot();
  await x.purger.forget(TOMB(2), [m2]);
  await x.purger.forget(TOMB(2), [m2], true);
  await x.purger.purge(TOMB(3), [m2]);
  x.p.tx((t) => x.ledger.serviceDeleted(t, { id: 'x1', account: 'acc_1', digests: ['d'] }));
  await back();
  assert.deepEqual(x.purger.again, [
    ...[`forget ${TOMB(2)}`, `forget_undone ${TOMB(2)}`, `purge ${TOMB(3)}`, 'service_delete x1'],
  ]);
  assert.deepEqual([x.blocks(m2), x.shown(m2)], ['[]', true]);
  assert.equal(x.lines().length, 5, 'what is done again adds no line');
  assert.equal(x.meta('ledger_n'), '5');
});

test('ledger.line_open: a line that the purger cannot do stops no start, its space stays closed, and it is done later', async (t) => {
  const x = await ledgerLab(t);
  const [m1, m2] = [x.message('one'), x.message('two')];
  const back = await x.snapshot();
  await x.purger.forget(TOMB(1), [m1]);
  await x.purger.forget(TOMB(1), [m1], true);
  await x.purger.purge(TOMB(2), [m2]);
  const works = forgetFails(x);
  const space = String(
    x.p.read((r) =>
      r
        .prepare('SELECT t.space FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id = ?')
        .get([m1]),
    )?.['space'],
  );
  const notices = () =>
    x.p
      .read((r) =>
        r.prepare("SELECT state FROM cards WHERE json_extract(body, '$.code') = 'removal_open'").all(),
      )
      .map((c) => c['state']);
  try {
    await back();
    // The undo of what could not be done waits for it, and the purge of another message does not.
    assert.deepEqual(x.purger.again, [`purge ${TOMB(2)}`]);
    assert.equal(x.blocks(m2), '[]');
    assert.equal(x.meta('ledger_n') ?? '0', '0', 'the next start tries it again');
    assert.deepEqual([x.ledger.isClosed(space), x.ledger.isClosed('another')], [true, false]);
    assert.equal(isClosedSpace(space), true);
    assert.deepEqual(notices(), ['open']);
    await x.ledger.settle();
    assert.deepEqual(notices(), ['open'], 'said once');
  } finally {
    works();
  }
  await x.ledger.settle();
  assert.deepEqual(x.purger.again.slice(1), [`forget ${TOMB(1)}`, `forget_undone ${TOMB(1)}`]);
  assert.equal(x.ledger.isClosed(space), false);
  assert.deepEqual(notices(), ['resolved'], 'it has nothing left to say');
  assert.equal(x.shown(m1), true);
  assert.equal(x.meta('ledger_n'), '3');
});

test('ledger.line_open: with a tap on "Go on" its space opens before the line is done, also at the next start (LC-35)', async (t) => {
  const x = await ledgerLab(t);
  const m1 = x.message('one');
  const back = await x.snapshot();
  await x.purger.forget(TOMB(1), [m1]);
  const works = forgetFails(x);
  const cards = () =>
    x.p.read((r) =>
      r
        .prepare("SELECT id, state, body FROM cards WHERE json_extract(body, '$.code') = 'removal_open'")
        .all(),
    );
  const space = String(
    x.p.read((r) =>
      r
        .prepare('SELECT t.space FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id = ?')
        .get([m1]),
    )?.['space'],
  );
  const tap = (action: 'go_on' | 'undo') => {
    const { act } = noticeActs.get('removal_open') ?? assert.fail('nobody hears the tap');
    const card = { id: String(cards()[0]?.['id']) } as CardRecord;
    return x.p.tx((tx) => act(tx, card, action, {} as Parameters<typeof act>[3]));
  };
  try {
    await back();
    assert.deepEqual((JSON.parse(String(cards()[0]?.['body'])) as NoticeCard).actions, ['go_on']);
    assert.throws(() => tap('undo'), /no such button/);
    assert.equal(isClosedSpace(space), true);
    assert.equal(tap('go_on'), 'final');
    assert.equal(isClosedSpace(space), false);
    // The line is owed as before, and nobody is asked about it a second time.
    assert.equal(x.meta('ledger_n') ?? '0', '0');
    await x.ledger.settle();
    await x.p.crash();
    assert.deepEqual([isClosedSpace(space), cards().length], [false, 1]);
  } finally {
    works();
  }
  await x.ledger.settle();
  assert.deepEqual(x.purger.again, [`forget ${TOMB(1)}`]);
  assert.deepEqual([x.meta('ledger_n'), x.meta('ledger_let_on') ?? null], ['1', null]);
});

test('ledger.line_open: a notice of a version that had no button gets "Go on" at the next start, and stays the one (LC-35)', async (t) => {
  const x = await ledgerLab(t);
  const m1 = x.message('one');
  const back = await x.snapshot();
  await x.purger.forget(TOMB(1), [m1]);
  const works = forgetFails(x);
  const cards = () =>
    x.p
      .read((r) =>
        r
          .prepare("SELECT id, state, body FROM cards WHERE json_extract(body, '$.code') = 'removal_open'")
          .all(),
      )
      .map((c) => ({
        ...{ id: String(c['id']), state: c['state'] },
        body: JSON.parse(String(c['body'])) as NoticeCard,
      }));
  const only = () => {
    const [card, ...more] = cards();
    assert.deepEqual(more, []);
    return card ?? assert.fail('there is no notice');
  };
  const rewrite = (body: NoticeCard): void => x.p.tx((tx) => tx.updateCard(only().id, { body }));
  const code = 'removal_open';
  const space = String(
    x.p.read((r) =>
      r
        .prepare('SELECT t.space FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id = ?')
        .get([m1]),
    )?.['space'],
  );
  try {
    await back();
    const { id, body } = only();
    rewrite({ code, text: 'It could not be taken out yet.', actions: ['ack'] });
    await x.p.crash();
    assert.deepEqual(body.actions, ['go_on']);
    assert.deepEqual(only(), { id, state: 'open', body });
    // One that has the button is not written anew.
    const own: NoticeCard = { code, text: 'It says so already.', actions: ['go_on'] };
    rewrite(own);
    await x.p.crash();
    assert.deepEqual(only(), { id, state: 'open', body: own });

    assert.equal(isClosedSpace(space), true);
    const { act } = noticeActs.get(code) ?? assert.fail('nobody hears the tap');
    x.p.tx((tx) => act(tx, { id } as CardRecord, 'go_on', {} as Parameters<typeof act>[3]));
    assert.equal(isClosedSpace(space), false);
  } finally {
    works();
  }
});

test('ledger.line_open: a notice goes as well when the line is done by the next start', async (t) => {
  const x = await ledgerLab(t);
  const m1 = x.message('one');
  const back = await x.snapshot();
  await x.purger.forget(TOMB(1), [m1]);
  const works = forgetFails(x);
  const open = () =>
    x.p.read((r) =>
      r
        .prepare(
          "SELECT id FROM cards WHERE json_extract(body, '$.code') = 'removal_open' AND state = 'open'",
        )
        .all(),
    ).length;
  try {
    await back();
    assert.equal(open(), 1);
  } finally {
    works();
  }
  await x.p.crash();
  assert.deepEqual([open(), x.meta('ledger_n')], [0, '1']);
});

test('ledger.line_open: what the owner switched on again stays on at every start while a line is open (LC-34)', async (t) => {
  const x = await ledgerLab(t);
  const m1 = x.message('one');
  const kept = x.p.device('c');
  x.p.item('thing_setting', HOST, 'allow');
  const back = await x.snapshot();
  await x.purger.forget(TOMB(1), [m1]);
  const lamp = (state: string): void =>
    x.p.tx((tx) => {
      putMeta(tx, 'fake_lamp:lmp_1', state, 1);
      if (state === 'stopped') x.ledger.stopped(tx, 'lamp', 'lmp_1');
    });
  const now = () => [x.meta('fake_lamp:lmp_1'), x.p.port('hostApproval').allowed()];
  const works = forgetFails(x);
  try {
    await back();
    lamp('stopped');
    hostOff(x);
    assert.deepEqual([now(), x.meta('ledger_n') ?? '0'], [['stopped', false], '0']);
    const off = await x.snapshot();
    lamp('runs');
    x.p.item('thing_setting', HOST, 'allow', kept);
    await x.p.crash();
    assert.deepEqual(now(), ['runs', true]);
    await x.p.crash();
    assert.deepEqual(now(), ['runs', true], 'and at the start after it');
    // One that was stopped once more has a line of its own, which a copy from before does not know.
    const on = await x.snapshot();
    lamp('stopped');
    await on();
    assert.deepEqual(now(), ['stopped', true]);
    await off();
    assert.deepEqual(now(), ['stopped', false]);
  } finally {
    works();
  }
  lamp('runs');
  await x.ledger.settle();
  assert.deepEqual([x.meta('ledger_n'), x.meta('ledger_switches')], ['4', null]);
  await x.p.crash();
  assert.deepEqual(now(), ['runs', false]);
});

test('ledger.line_open: a line about something that belongs to no space can be about all of them', () => {
  const rows: Record<string, { space: string | null }> = {
    fct_owner: { space: null },
    fct_work: { space: 'work' },
    msg_home: { space: 'personal' },
  };
  const r = { prepare: () => ({ get: ([id]: [string]) => rows[id] }) } as unknown as Parameters<
    typeof spacesOf
  >[0];
  const of = (...refs: string[]) => spacesOf(r, { kind: 'purge', refs } as never);
  assert.deepEqual(of('fct_work', 'msg_home', 'msg_gone'), new Set(['work', 'personal']));
  assert.equal(of('fct_work', 'fct_owner'), 'all');
});

test('ledger.trust_lines: what ended stays ended in a copy from before, and a switch signed on again stands', async (t) => {
  const x = await ledgerLab(t);
  const [dropped, revoked, kept] = [x.p.device('a'), x.p.device('b'), x.p.device('c')];
  const beside = x.p.device('beside the host', { hostInstalled: true });
  x.p.item('thing_setting', HOST, 'allow');
  x.p.grant(
    { tool: 'fixture_send', operation: 'send', subject: { account: x.p.mail, peer: 'sam' } } as never,
    dropped,
  );
  const back = await x.snapshot();

  x.p.port('devices').dropApproval(dropped.deviceId, dropped.keyId, 'owner');
  x.p.port('devices').revoke(revoked.deviceId, 'owner');
  hostOff(x);
  await back();
  assert.deepEqual(
    [x.keyState(dropped.keyId), x.deviceState(dropped.deviceId)],
    ['retired', 'enrolled'],
    'before anything listens',
  );
  assert.deepEqual([x.keyState(revoked.keyId), x.deviceState(revoked.deviceId)], ['retired', 'revoked']);
  assert.equal(x.p.port('hostApproval').allowed(), false);
  assert.equal(x.keyState(kept.keyId), 'active');
  const grants = x.p.read((r) => r.prepare('SELECT state FROM grants').all()).map((g) => g['state']);
  assert.deepEqual(grants, ['suspended'], 'what the key had signed is suspended with it');

  // Nothing that an old key signs counts, and one of a key that is in force does.
  x.p.known(x.p.mail, 'sam@known.example');
  const w = await x.p.atWork();
  const asked = await x.p.propose(w.ctx, send(reply(x.p.mail, 'thread-1'), 'Text'));
  const id = String(asked.action?.id);
  for (const by of [dropped, revoked, beside]) assert.throws(() => x.p.decide(id, 'once', { by }));
  assert.equal(x.p.action(id).state, 'proposed');
  x.p.decide(id, 'once', { by: kept });
  assert.equal(x.p.action(id).state, 'approved');

  x.p.item('thing_setting', HOST, 'allow', kept);
  await x.p.crash();
  assert.equal(x.p.port('hostApproval').allowed(), true, 'the owner signed it on again after that line');
  assert.equal(x.lines().filter((l) => l.kind === 'host_approval').length, 1);
  // Also when the file is damaged elsewhere and every line is gone through again.
  const [first = '', ...rest] = readFileSync(x.path, 'utf8').split('\n');
  await x.p.crash(() => writeFileSync(x.path, [`${first}?`, ...rest].join('\n')));
  assert.equal(x.meta('ledger_rebuilt'), '2');
  assert.equal(x.lines().filter((l) => l.kind === 'host_approval').length, 1);
  assert.equal(x.p.port('hostApproval').allowed(), true);
  hostOff(x);
  assert.equal(x.lines().filter((l) => l.kind === 'host_approval').length, 2, 'each time has its own line');
});

test('ledger.not_me: a tap has a line of its own with every device that it ended, also of one that was removed before', async (t) => {
  const x = await ledgerLab(t);
  const [first, second] = [x.p.device('a'), x.p.device('b')];
  const both = [first.deviceId, second.deviceId];
  x.p.port('devices').revoke(first.deviceId, 'owner');
  const tap = (): void =>
    x.p.tx((t) => {
      x.ledger.deviceRevoked(t, first.deviceId, [first.keyId], both);
      x.ledger.deviceRevoked(t, second.deviceId, [second.keyId], both);
    });
  tap();
  tap();
  // A plain line says no more than the one that is there.
  x.p.tx((t) => x.ledger.deviceRevoked(t, second.deviceId, [second.keyId]));
  const said = (): unknown[] =>
    x.lines().map((l) => (l.kind === 'device' ? [l.deviceId, l.notMe] : [l.kind]));
  const taps = both.map((id) => [id, both]);
  assert.deepEqual(said(), [[first.deviceId, undefined], ...taps]);
  assert.equal(x.ledger.proof(second.deviceId).keyId, x.ledger.proof(first.deviceId).keyId);

  // A file that is lost is made anew from the database, which knows whose they were.
  x.p.tx((t) =>
    t
      .prepare("UPDATE devices SET state = 'revoked', revoked_at = 5, disowned_at = 7 WHERE id IN (?, ?)")
      .run(both),
  );
  await x.p.crash(() => rmSync(x.path));
  assert.deepEqual(said().slice(-2), taps);
});

test('ledger.stopped: what the owner stopped stays stopped with an old copy, and what is signed again later stands', async (t) => {
  const x = await ledgerLab(t);
  const lamp = (state: string): void =>
    x.p.tx((tx) => {
      putMeta(tx, 'fake_lamp:lmp_1', state, 1);
      if (state === 'stopped') x.ledger.stopped(tx, 'lamp', 'lmp_1');
    });
  lamp('runs');
  const back = await x.snapshot();
  lamp('stopped');
  await back();
  assert.equal(x.meta('fake_lamp:lmp_1'), 'stopped');
  lamp('runs');
  await x.p.crash();
  assert.equal(x.meta('fake_lamp:lmp_1'), 'runs');
  lamp('stopped');
  assert.deepEqual(
    x.lines().map((l) => [l.kind, l.proof]),
    [
      ['stopped', undefined],
      ['stopped', undefined],
    ],
  );

  // Rather no start than one in which something runs that was stopped.
  const again = await x.snapshot();
  x.p.tx((tx) => x.ledger.stopped(tx, 'unheard_of', 'a'));
  await assert.rejects(again(), /unheard_of/);
});

test('ledger.since: every purge, revoked device and ended key with the word of the present key', async (t) => {
  const old = identityOf(newKey());
  const x = await ledgerLab(t, { identity: old });
  const m = x.message('one');
  const d = x.p.device('a');
  await x.purger.purge(TOMB(1), [m]);
  await x.purger.forget(TOMB(2), [m]);
  x.p.port('devices').revoke(d.deviceId, 'owner');
  hostOff(x);
  const all = x.ledger.since(0, x.ledger.head(), 100);
  assert.deepEqual(
    all.map((e) => [e.n, e.kind, e.id, e.refs]),
    [
      [1, 'purge', TOMB(1), [m]],
      [3, 'device', d.deviceId, [d.keyId]],
    ],
  );
  assert.deepEqual(
    x.ledger.since(0, 4, 1).map((e) => e.n),
    [1],
  );
  assert.deepEqual(x.ledger.since(1, 2, 9), []);
  const checks = (key: IdentityKey) =>
    x.ledger.since(0, 9, 9).map(({ kind, id, refs, proof }) => {
      const holds = [proof, x.ledger.proof(id)].map((p) =>
        proofHolds({ v: 1, kind, id, refs }, p, [key.publicKey()]),
      );
      return holds.every(Boolean);
    });
  assert.deepEqual(checks(old), [true, true]);
  const now = identityOf(newKey());
  x.setIdentity(now);
  await x.p.crash();
  assert.deepEqual(checks(now), [true, true], 'who paired after a restore knows only the present key');
});
