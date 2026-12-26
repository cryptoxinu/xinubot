import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { ceilingOf, countingValue, findItem } from '../../src/policy/signed-items.ts';
import { settingOf } from '../../src/policy/settings.ts';
import { XinuError } from '../../src/errors.ts';
import { rest } from '../support/engine-start.ts';
import { hostBeside, putBack, rowsOf } from '../support/host-beside.ts';
import { changesStart, confirm, setting, stage } from '../support/policy-changes.ts';
import type { PolicyTest } from '../support/policy-start.ts';
import { putItem, signItem, signLimit } from '../support/signer.ts';
import { codeIs } from '../support/temp-store.ts';

const KEY = '*/*/fixture_send.send';
const LIST = 'primary.tools.allow';

/** The real policy with a Xinu Host beside it that checks and remembers as the real one does. */
async function withHost(t: TestContext) {
  const { memory, mac, wire, meets } = hostBeside();
  const { p, devices } = await changesStart(t, wire);
  const { ask, restart, refused } = await meets(p);
  return {
    ...{ p, devices, memory, mac, ask, restart, refused },
    async sign(kind: string, key: string, value: Json): Promise<void> {
      const staged = await stage(p, { kind, key, value });
      if (staged.inForce !== true) await confirm(p, staged);
    },
    counts: (kind: string, key: string): Json | undefined => p.read((r) => countingValue(r, kind, key)),
    trust: (kind: string, key: string) => p.read((r) => findItem(r, kind, key)?.trust),
  };
}

test('host_rules.old_row: a permission that the owner took back gives nothing when its row comes back', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  assert.equal(x.counts('thing_setting', KEY), 'allow');
  const old = rowsOf(x.p);
  await x.sign('thing_setting', KEY, 'block');
  await x.restart(putBack(old));
  assert.equal(x.counts('thing_setting', KEY), 'block');
  assert.equal(x.trust('thing_setting', KEY), 'old');
  const [row, ...more] = x.refused();
  assert.deepEqual([row?.['refused'], row?.['kind'], row?.['key'], more], ['old', 'thing_setting', KEY, []]);
  assert.ok(Number(row?.['newest']) > Number(row?.['revision']));

  // One row for it, however often it asks.
  await x.ask();
  assert.equal(x.refused().length, 1);
  assert.ok(x.p.port('auditLog').verify().ok);

  // The way through: what the owner signs next is the newest again.
  await x.sign('thing_setting', KEY, 'allow');
  assert.equal(x.counts('thing_setting', KEY), 'allow');
  await x.restart();
  assert.equal(x.counts('thing_setting', KEY), 'allow');
});

for (const spoilt of [false, true])
  test(`host_rules.many: hundreds are told in a few messages${spoilt ? ', and one by one when nobody can read them so' : ''}`, async (t) => {
    const x = await withHost(t);
    const before = x.mac.asked;
    x.mac.spoilt = spoilt;
    await x.restart((db) => {
      const put = db.prepare(
        `INSERT INTO folders (id, space, label, path, opened_by, access, device_id, body, key_id, signature,
           created_at, revoked_at)
         VALUES (?, 'work', 'Plans', '/Work/Plans', 'daemon', 'read', '', '', '', '', 1, 2)`,
      );
      for (let n = 0; n < 450; n += 1) put.run(`fld_${String(n).padStart(26, '0')}`);
    });
    assert.equal(x.memory.known().closed.length, 450);
    assert.ok(x.mac.asked - before <= (spoilt ? 460 : 8), `${x.mac.asked - before} messages`);
    const told = x.mac.asked;
    await x.ask();
    assert.ok(x.mac.asked - told <= 2, 'none of them is told again');
  });

test('host_rules.many: when the answer to many is lost, all are told again and mean the same', async (t) => {
  const x = await withHost(t);
  const keys = [KEY, 'primary/work/fixture_send.send'];
  for (const key of keys) await x.sign('thing_setting', key, 'allow');
  const old = rowsOf(x.p);
  x.mac.down = true;
  for (const key of keys) await x.sign('thing_setting', key, null);
  [x.mac.down, x.mac.lost] = [false, 1];
  await x.ask();
  assert.equal(rowsOf(x.p).length, 2, 'they wait until somebody says that they were heard');
  const heard = x.memory.known().rules;
  assert.deepEqual(
    heard.map((r) => r.removed),
    [true, true],
  );
  await x.ask();
  assert.deepEqual([rowsOf(x.p), x.memory.known().rules], [[], heard]);
  await x.restart(putBack(old));
  for (const key of keys) assert.equal(x.counts('thing_setting', key), 'block');
});

test('host_rules.removed: a permission that was signed away stays away', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  const old = rowsOf(x.p);
  await x.sign('thing_setting', KEY, null);
  assert.equal(x.memory.known().rules[0]?.removed, true);
  assert.deepEqual(rowsOf(x.p), [], 'nothing waits when Xinu Host has heard of it');
  await x.restart(putBack(old));
  assert.equal(x.counts('thing_setting', KEY), 'block');
  assert.equal(x.refused()[0]?.['refused'], 'old');
});

test('host_rules.removed_and_killed: what was signed away while Xinu Host was silent is told after a kill', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  const staged = await stage(x.p, setting(null));
  x.mac.down = true;
  if (staged.inForce !== true) await confirm(x.p, staged);
  assert.deepEqual(
    rowsOf(x.p).map((r) => [r['key'], r['value'], r['state']]),
    [[KEY, 'null', 'pending']],
  );
  assert.equal(x.counts('thing_setting', KEY), undefined);
  await x.p.crash();
  x.mac.down = false;
  await x.ask();
  assert.equal(x.memory.known().rules[0]?.removed, true);
  assert.deepEqual(rowsOf(x.p), []);
  assert.equal(x.counts('thing_setting', KEY), undefined);
});

test('host_rules.missing: a block that was deleted is still a block', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'block');
  await x.sign('bot_permission', LIST, ['fixture_read']);
  await x.restart((db) => db.exec('DELETE FROM policy_items'));
  assert.equal(x.counts('thing_setting', KEY), 'block');
  assert.deepEqual(x.counts('bot_permission', LIST), []);
  assert.deepEqual(
    x.refused().map((b) => b['refused']),
    ['missing', 'missing'],
  );
});

test('host_rules.unsigned: a rule without a signature in the place of a signed one counts as closed', async (t) => {
  const x = await withHost(t);
  await x.sign('bot_permission', LIST, ['fixture_read']);
  await x.sign('thing_setting', 'undo_seconds', 30);
  await x.restart((db) => {
    const change = db.prepare('UPDATE policy_items SET value = ?, signature = NULL WHERE key = ?');
    change.run('["fixture_send"]', LIST);
    change.run('0', 'undo_seconds');
  });
  assert.deepEqual(x.counts('bot_permission', LIST), []);
  assert.equal(x.counts('thing_setting', 'undo_seconds'), 30);
  assert.deepEqual(
    x.refused().map((b) => b['refused']),
    ['unsigned', 'unsigned'],
  );
});

test('host_rules.foreign_key: a key that only the database knows signs nothing', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'block');
  // Whoever writes the database can enrol a phone of their own in it, and sign with that.
  const thief = x.p.device('The phone of a thief');
  const at = x.p.clock.now();
  const item = { kind: 'thing_setting', key: KEY, value: 'allow', at };
  x.p.tx((t) => {
    putItem(t, { ...item, signature: signItem(thief, { ...item, epoch: 1, version: 99 }) });
    putItem(t, {
      ...{ ...item, key: 'primary/work/fixture_send.send' },
      signature: signItem(thief, { ...item, key: 'primary/work/fixture_send.send', epoch: 1, version: 99 }),
    });
  });
  await x.restart();
  assert.equal(x.counts('thing_setting', KEY), 'block');
  assert.equal(x.counts('thing_setting', 'primary/work/fixture_send.send'), undefined);
  assert.equal(x.trust('thing_setting', 'primary/work/fixture_send.send'), 'unheard');
});

test('host_rules.limit: a higher limit from before does not come back', async (t) => {
  const x = await withHost(t);
  const raise = (ceilingMicro: number) =>
    x.p.signedRoute('POST /limits/raise', { kind: 'limit', limit: 'day', ceilingMicro });
  await raise(9_000_000);
  const old = rowsOf(x.p);
  await x.p.clock.advance(1000);
  await raise(1_000_000);
  assert.equal(
    x.p.read((r) => ceilingOf(r, 'day')),
    1_000_000,
  );
  await x.restart(putBack(old));
  assert.equal(
    x.p.read((r) => ceilingOf(r, 'day')),
    null,
    'no money goes out before it is signed again',
  );
  assert.equal(x.refused()[0]?.['refused'], 'old');
  await x.p.clock.advance(1000);
  await raise(2_000_000);
  assert.equal(
    x.p.read((r) => ceilingOf(r, 'day')),
    2_000_000,
  );

  // Two of one moment, or one of a slow clock, would leave open which is the newest.
  const early = { kind: 'limit', limit: 'day', ceilingMicro: 5, expiresAt: x.p.clock.now() + 30_000 };
  await assert.rejects(x.p.signedRoute('POST /limits/raise', early), codeIs('conflict'));
});

test('host_rules.ended: a grant, a key and a device that have ended end again in an old copy', async (t) => {
  const x = await withHost(t);
  const subject = { account: x.p.mail, handle: 'sam@known.example' };
  const grant = x.p.grant({ tool: 'fixture_send', operation: 'send', subject: subject as never });
  const [gone, retired] = [x.p.device('A lost phone'), x.p.device('Another phone')];
  assert.equal(x.p.grantRow(grant).state, 'in_force');
  x.memory.grants.add(grant);
  x.memory.endDevice(gone.deviceId, [gone.keyId]);
  x.memory.endKey(retired.keyId);
  await x.restart();
  assert.equal(x.p.grantRow(grant).state, 'revoked');
  const states = (sql: string, id: string) => x.p.read((r) => r.prepare(sql).get([id]))?.['state'];
  assert.equal(states('SELECT state FROM devices WHERE id = ?', gone.deviceId), 'revoked');
  for (const { keyId } of [gone, retired])
    assert.equal(states('SELECT state FROM approval_keys WHERE key_id = ?', keyId), 'retired');
  assert.equal(states('SELECT state FROM approval_keys WHERE key_id = ?', x.p.phone.keyId), 'active');
});

test('host_rules.no_answer: without Xinu Host nothing that lets more happen counts', async (t) => {
  const x = await withHost(t);
  const other = '*/*/fixture_other.do';
  await x.sign('thing_setting', KEY, 'allow');
  await x.sign('thing_setting', other, 'block');
  x.mac.down = true;
  await x.restart();
  assert.equal(x.trust('thing_setting', KEY), 'unheard');
  assert.equal(x.counts('thing_setting', KEY), undefined);
  assert.equal(x.counts('thing_setting', other), 'block', 'what takes away goes on');
  // Nobody can say which keys have ended, so no signature that gives more is taken either.
  const staged = await stage(x.p, setting('allow', other));
  await assert.rejects(confirm(x.p, staged), {
    code: 'policy_blocked',
    message: 'Xinu Host is not answering. Nothing was changed. Try again in a minute.',
  });

  // It asks again by itself, and then all of it counts.
  x.mac.down = false;
  await x.p.clock.advance(30_000);
  await x.ask();
  assert.equal(x.counts('thing_setting', KEY), 'allow');
  await confirm(x.p, staged);
  assert.equal(x.counts('thing_setting', other), 'allow');
});

test('host_rules.lost_answer: a change is told again until Xinu Host has heard of it', async (t) => {
  const x = await withHost(t);
  const staged = await stage(x.p, setting('allow'));
  x.mac.down = true;
  // The owner does not read "Saved" for what does not count yet.
  await assert.rejects(confirm(x.p, staged), codeIs('timeout'));
  assert.equal(x.counts('thing_setting', KEY), undefined, 'not before it is known there');
  x.mac.down = false;
  const { asked } = x.mac;
  await x.p.clock.advance(30_000);
  await rest();
  assert.ok(x.mac.asked > asked);
  assert.equal(x.counts('thing_setting', KEY), 'allow');
});

test('host_rules.old_file: an old copy goes on after the last version that was signed', async (t) => {
  const x = await withHost(t);
  const version = (): number =>
    Number(
      x.p.read((r) => r.prepare("SELECT value FROM meta WHERE key = 'policy_version'").get())?.['value'],
    );
  await x.sign('thing_setting', KEY, 'allow');
  const [items, before] = [rowsOf(x.p), version()];
  await x.sign('thing_setting', KEY, 'always_ask');
  await x.sign('thing_setting', KEY, 'block');
  const newest = version();
  await x.restart((db) => {
    putBack(items)(db);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'policy_version'").run(before);
  });
  assert.equal(version(), newest);
  assert.equal(x.counts('thing_setting', KEY), 'block');
  await x.sign('thing_setting', KEY, 'allow');
  assert.equal(x.counts('thing_setting', KEY), 'allow');
});

test('host_rules.restore: after a restore the owner signs under the new epoch, and that counts', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  await x.sign('thing_setting', KEY, 'block');
  const next = Math.floor(x.p.clock.now() / 1000);
  // What a restore leaves: a higher epoch, and a phone that was paired anew.
  await x.restart((db) => {
    db.prepare("UPDATE meta SET value = ? WHERE key = 'epoch'").run(next);
    db.exec('DELETE FROM policy_items');
  });
  assert.equal(x.counts('thing_setting', KEY), 'block');
  await x.sign('thing_setting', KEY, 'allow');
  assert.equal(x.counts('thing_setting', KEY), 'allow');
  const [rule] = x.memory.known().rules;
  assert.equal(rule?.epoch, next);
});

test('host_rules.broken_row: a row that nobody can read holds up nothing else', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  const body: JsonObject = { body: 'x', keyId: 'k', signature: 's', diff: 'd' };
  await x.restart((db) => {
    const put = db.prepare(
      `INSERT INTO policy_items (id, kind, key, value, state, signature, created_at)
       VALUES (?, 'thing_setting', ?, '"allow"', 'in_force', ?, 0)`,
    );
    put.run('one', 'primary/work/a.b', '{"body":');
    put.run('two', 'primary/work/c.d', JSON.stringify(body));
    put.run(
      'three',
      'primary/work/e.f',
      signLimit(x.p.phone, { key: 'day', ceilingMicro: 1, epoch: 1, at: 0 }),
    );
  });
  assert.equal(x.counts('thing_setting', KEY), 'allow');
  for (const key of ['a.b', 'c.d', 'e.f'])
    assert.equal(x.counts('thing_setting', `primary/work/${key}`), undefined);
});

const raise = (p: PolicyTest, limit: string, ceilingMicro: number, more: JsonObject = {}) =>
  p.signedRoute('POST /limits/raise', { kind: 'limit', limit, ceilingMicro, ...more });
const dayOf = (p: PolicyTest): number | null => p.read((r) => ceilingOf(r, 'day'));
const versionOf = (p: PolicyTest): number =>
  Number(p.read((r) => r.prepare("SELECT value FROM meta WHERE key = 'policy_version'").get())?.['value']);

test('host_rules.broken_row: a row whose signature says nothing shuts out no other rule', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  await x.restart((db) => {
    const put = db.prepare(
      `INSERT INTO policy_items (id, kind, key, value, state, signature, created_at)
       VALUES (?, 'thing_setting', ?, '"allow"', 'in_force', ?, 0)`,
    );
    for (const [n, text] of ['null', '1', '[]', '"a"', '{}'].entries())
      put.run(`row${n}`, `primary/work/a.b${n}`, text);
  });
  assert.equal(x.counts('thing_setting', KEY), 'allow');
  await x.sign('thing_setting', KEY, 'block');
  assert.equal(x.counts('thing_setting', KEY), 'block');
});

test('host_rules.one_refused: an error about one rule is an answer about that one', async (t) => {
  const x = await withHost(t);
  const other = '*/*/fixture_other.do';
  await x.sign('thing_setting', KEY, 'allow');
  const seen = x.memory.seen.bind(x.memory);
  x.memory.seen = (rule) => {
    if (rule.key === other) throw new XinuError('invalid_argument', 'a text that cannot be sent');
    return seen(rule);
  };
  await assert.rejects(x.sign('thing_setting', other, 'allow'), codeIs('policy_blocked'));
  assert.equal(x.counts('thing_setting', KEY), 'allow');
  assert.equal(x.counts('thing_setting', other), undefined);
  await raise(x.p, 'day', 7_000_000);
  assert.equal(dayOf(x.p), 7_000_000);
});

test('host_rules.one_late_answer: what was confirmed stays, and what waited for money goes on', async (t) => {
  const x = await withHost(t);
  await raise(x.p, 'day', 9_000_000);
  await raise(x.p, 'month', 9_000_000);
  await x.sign('thing_setting', KEY, 'allow');
  let told = 0;
  const signals = x.p.port('signals');
  const real = signals.limitChanged.bind(signals);
  signals.limitChanged = () => {
    told += 1;
    real();
  };
  x.mac.once = 1;
  await x.sign('thing_setting', '*/*/fixture_other.do', 'block');
  assert.equal(dayOf(x.p), 9_000_000);
  assert.equal(x.counts('thing_setting', KEY), 'allow');
  assert.equal(x.counts('thing_setting', '*/*/fixture_other.do'), 'block');
  assert.equal(told, 0);
  await x.p.clock.advance(30_000);
  await rest();
  assert.equal(told, 1, 'the limits are looked at again when it answers');
});

test('host_rules.notice: limits that nobody can check are not asked for as if they were missing', async (t) => {
  const x = await withHost(t);
  await raise(x.p, 'day', 9_000_000);
  await raise(x.p, 'month', 9_000_000);
  x.mac.down = true;
  await x.restart();
  const w = await x.p.atWork();
  const ask = () =>
    w.ctx.budget.reserve({ runId: w.run.id, stepId: 'stp_1', attempt: 1, amountMicro: 1, priceVersion: 1 });
  assert.equal(ask().ok, false);
  assert.equal(ask().ok, false);
  const texts = x.p.cards('notice').map((c) => JSON.stringify(c.body['text']));
  assert.deepEqual(
    texts.filter((text) => /spending limit/.test(text)),
    ['"Xinu Host is not answering, so nobody can check your spending limits. Work goes on when it answers."'],
  );
  x.mac.down = false;
  await x.ask();
  assert.equal(ask().ok, true);
  await w.end();
});

test('host_rules.refused: what Xinu Host does not take is not called saved, and is told again when it knows the key', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  const old = rowsOf(x.p);
  const second = x.devices.enrol(x.p.phone, 'A second phone');
  // The word that its key counts now is on its way, and Xinu Host is slow to take it.
  let arrives = (): void => undefined;
  const slow = new Promise<void>((resolve) => (arrives = resolve));
  await x.p.port('trust').attach('host', async (c) => {
    if (c.kind !== 'device_enrol') return;
    await slow;
    x.memory.trust(second);
  });
  x.devices.signIn(second);
  const byIt = async (value: Json, key: string): Promise<void> => {
    await confirm(x.p, await stage(x.p, setting(value, key)), {}, second);
  };
  const notYet = { code: 'policy_blocked', details: { reason: 'not_confirmed' } };
  const other = '*/*/fixture_other.do';
  await assert.rejects(byIt(null, KEY), notYet);
  await assert.rejects(byIt('allow', other), notYet);
  assert.equal(x.memory.known().rules[0]?.removed, false);
  assert.equal(rowsOf(x.p).filter((r) => r['state'] === 'pending').length, 1, 'the removal is not lost');
  assert.equal(x.counts('thing_setting', KEY), 'block', 'it is not allowed any more, whoever is right');

  arrives();
  await rest();
  assert.equal(x.counts('thing_setting', other), 'allow');
  assert.equal(x.memory.known().rules.find((r) => r.key === KEY)?.removed, true);
  await x.restart(putBack(old));
  assert.equal(x.counts('thing_setting', KEY), 'block');
});

test('host_rules.exception: an exception that does not count yet opens nothing that a wider rule has closed', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'block');
  const second = x.devices.enrol(x.p.phone, 'A second phone');
  let arrives = (): void => undefined;
  const slow = new Promise<void>((resolve) => (arrives = resolve));
  await x.p.port('trust').attach('host', async (c) => {
    if (c.kind !== 'device_enrol') return;
    await slow;
    x.memory.trust(second);
  });
  x.devices.signIn(second);
  const exact = 'primary/work/fixture_send.send';
  const holds = (): string =>
    x.p.read((r) => settingOf(r, { bot: 'primary', space: 'work', tool: 'fixture_send', operation: 'send' }));
  await assert.rejects(
    confirm(x.p, await stage(x.p, setting('always_ask', exact)), {}, second),
    codeIs('policy_blocked'),
  );
  assert.equal(
    x.p.read((r) => findItem(r, 'thing_setting', exact)?.value),
    'always_ask',
  );
  assert.notEqual(x.trust('thing_setting', exact), 'in_force');
  assert.equal(holds(), 'block');
  arrives();
  await rest();
  assert.equal(x.trust('thing_setting', exact), 'in_force');
  assert.equal(holds(), 'always_ask');
});

test('host_rules.silent: what takes away holds at once and is told later, what gives waits', async (t) => {
  const x = await withHost(t);
  await raise(x.p, 'day', 9_000_000);
  await x.sign('thing_setting', KEY, 'allow');
  const silent = {
    code: 'policy_blocked',
    message: 'Xinu Host is not answering. Nothing was changed. Try again in a minute.',
  };
  x.mac.down = true;
  await x.restart();
  await x.sign('thing_setting', KEY, 'block');
  assert.equal(x.counts('thing_setting', KEY), 'block');
  await x.sign('bot_permission', LIST, ['fixture_read']);
  assert.deepEqual(x.counts('bot_permission', LIST), ['fixture_read']);
  await assert.rejects(x.sign('thing_setting', KEY, 'allow'), silent);
  assert.equal(x.counts('thing_setting', KEY), 'block', 'nothing was changed');
  await x.p.clock.advance(1000);
  await assert.rejects(raise(x.p, 'day', 10_000_000), silent);
  await assert.rejects(raise(x.p, 'month', 1), silent, 'without one no money goes out, so the first gives');
  await assert.rejects(raise(x.p, 'day', 1_000_000), codeIs('timeout'), 'it is not said to count');
  assert.equal(dayOf(x.p), null, 'nothing at all goes out before it answers');
  // A kill on top of it loses nothing.
  await x.restart();
  assert.equal(x.counts('thing_setting', KEY), 'block');

  x.mac.down = false;
  await x.ask();
  assert.equal(dayOf(x.p), 1_000_000);
  const kept = Object.fromEntries(x.memory.known().rules.map((r) => [r.key, r.digest]));
  assert.equal(x.counts('thing_setting', KEY), 'block');
  assert.equal(Object.keys(kept).length, 3);
  await x.restart();
  assert.deepEqual([dayOf(x.p), x.refused()], [1_000_000, []]);
});

test('host_rules.silent: a lower limit counts at once when Xinu Host had answered before', async (t) => {
  const x = await withHost(t);
  await raise(x.p, 'day', 9_000_000);
  x.mac.down = true;
  await x.p.clock.advance(1000);
  await raise(x.p, 'day', 1_000_000);
  assert.equal(dayOf(x.p), 1_000_000);
});

test('host_rules.version: a version that somebody wrote far ahead locks nothing', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  const before = versionOf(x.p);
  for (const version of [Number.MAX_SAFE_INTEGER - 1, 2 ** 40, before + 2 ** 21]) {
    await x.restart((db) =>
      db.prepare("UPDATE meta SET value = ? WHERE key = 'policy_version'").run(String(version)),
    );
    await x.sign('thing_setting', KEY, 'block');
    await x.sign('thing_setting', KEY, 'allow');
    assert.equal(x.counts('thing_setting', KEY), 'allow', String(version));
    assert.ok(versionOf(x.p) < before + 100, String(version));
  }
});

test('host_rules.limit_time: two limits of one time, and one of next year, are refused', async (t) => {
  const x = await withHost(t);
  const expiresAt = x.p.clock.now() + 30_000;
  await raise(x.p, 'day', 9_000_000, { expiresAt });
  await assert.rejects(raise(x.p, 'day', 5, { expiresAt }), codeIs('conflict'));
  assert.equal(dayOf(x.p), 9_000_000);
  const year = x.p.clock.now() + 365 * 24 * 60 * 60_000;
  await assert.rejects(raise(x.p, 'day', 5, { expiresAt: year }), codeIs('invalid_argument'));
  await x.p.clock.advance(1000);
  await raise(x.p, 'day', 2_000_000);
  assert.equal(dayOf(x.p), 2_000_000);
});

test('host_rules.forgotten: an older Xinu Host dropped its memory, and the owner is told', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  x.memory.forget();
  await x.restart();
  assert.equal(x.counts('thing_setting', KEY), 'allow', 'the rules of the database are told anew');
  const notices = x.p.cards('notice').filter((c) => c.body['code'] === 'rules_told_anew');
  assert.equal(notices.length, 1);
  assert.deepEqual(x.p.auditRows('policy').filter(({ body }) => 'hostForgot' in body).length, 1);
  await x.restart();
  assert.equal(x.p.cards('notice').filter((c) => c.body['code'] === 'rules_told_anew').length, 1);
});

test('host_rules.full_disk: a failure that cannot be written down ends no later question', async (t) => {
  const x = await withHost(t);
  const store = x.p.f.store;
  assert.ok(store !== null);
  const real = store.tx.bind(store);
  store.tx = () => {
    throw new Error('the disk is full');
  };
  x.mac.down = true;
  await x.ask();
  store.tx = real;
  x.mac.down = false;
  const { asked } = x.mac;
  await x.p.clock.advance(30_000);
  await rest();
  assert.ok(x.mac.asked > asked, 'it asks again by itself');
  await x.sign('thing_setting', KEY, 'allow');
  assert.equal(x.counts('thing_setting', KEY), 'allow');
});

test('host_rules.nobody_yet: no app reads "Saved" for what gives something before Xinu Host has answered', async (t) => {
  const x = await withHost(t);
  x.mac.down = true;
  await x.restart();
  // Without a setting everything is allowed, so this gives nothing more. It counts for nothing all the same.
  await assert.rejects(x.sign('thing_setting', KEY, 'allow'), codeIs('timeout'));
  await x.sign('thing_setting', '*/*/fixture_other.do', 'block');
  x.mac.down = false;
  await x.ask();
  assert.equal(x.counts('thing_setting', KEY), 'allow');
});

test('host_rules.forgotten: the owner is told of it also when a kill comes after the first word', async (t) => {
  const x = await withHost(t);
  await x.sign('thing_setting', KEY, 'allow');
  x.memory.forget();
  const seen = x.memory.seen.bind(x.memory);
  x.memory.seen = (rule) => {
    seen(rule);
    throw new Error('killed');
  };
  await x.restart();
  assert.equal(x.memory.known().remembers, true);
  x.memory.seen = seen;
  await x.restart();
  const notices = x.p.cards('notice').filter((c) => c.body['code'] === 'rules_told_anew');
  assert.equal(notices.length, 1);
  assert.equal(x.p.auditRows('policy').filter(({ body }) => 'hostForgot' in body).length, 1);
});
