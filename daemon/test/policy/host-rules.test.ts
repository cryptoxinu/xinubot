import assert from 'node:assert/strict';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject, PolicyRule } from '@xinu/proto';
import { ceilingOf, countingValue, findItem } from '../../src/policy/signed-items.ts';
import type { PolicyHost } from '../../src/policy/host-rules.ts';
import { rest } from '../support/engine-start.ts';
import { HostMemory } from '../support/host-memory.ts';
import { changesStart, confirm, setting, stage } from '../support/policy-changes.ts';
import type { PolicyTest } from '../support/policy-start.ts';
import { putItem, signItem, signLimit } from '../support/signer.ts';
import { codeIs } from '../support/temp-store.ts';

const KEY = '*/*/fixture_send.send';
const LIST = 'primary.tools.allow';

/** The real policy with a Xinu Host beside it that checks and remembers as the real one does. */
async function withHost(t: TestContext) {
  const memory = new HostMemory();
  const mac = { down: false, asked: 0 };
  const at = { now: (): number => Date.now() };
  const answer = <T>(give: () => T): Promise<T> => {
    mac.asked += 1;
    return mac.down ? Promise.reject(new Error('no answer')) : Promise.resolve(give());
  };
  const policyHost: PolicyHost = {
    known: () => answer(() => memory.known()),
    // Over the channel it is JSON.
    seen: (rule) => answer(() => memory.seen(JSON.parse(JSON.stringify(rule)) as PolicyRule, at.now())),
  };
  const { p, devices } = await changesStart(t, (h) => h.provide('policyHost', policyHost));
  at.now = () => p.clock.now();
  memory.trust(
    p.phone,
    Number(p.read((r) => r.prepare("SELECT value FROM meta WHERE key = 'epoch'").get())?.['value']),
  );
  const ask = (): Promise<void> => p.port('hostRules').ask();
  await ask();
  return {
    ...{ p, devices, memory, mac, ask },
    async sign(kind: string, key: string, value: Json): Promise<void> {
      const staged = await stage(p, { kind, key, value });
      if (staged.inForce !== true) await confirm(p, staged);
    },
    /** A kill, a hand in the database, and a start. The new daemon has asked before anything else of it works. */
    async restart(meanwhile?: (db: DatabaseSync) => void): Promise<void> {
      await p.crash(meanwhile);
      await ask();
    },
    counts: (kind: string, key: string): Json | undefined => p.read((r) => countingValue(r, kind, key)),
    trust: (kind: string, key: string) => p.read((r) => findItem(r, kind, key)?.trust),
    refused: () => p.auditRows('policy').flatMap(({ body }) => ('refused' in body ? [body] : [])),
  };
}

type Kept = Record<string, SQLInputValue>[];
const rowsOf = (p: PolicyTest): Kept => p.read((r) => r.prepare('SELECT * FROM policy_items').all([]));
/** Puts the rows of an old copy in the place of those that are there. */
const putBack =
  (rows: Kept) =>
  (db: DatabaseSync): void => {
    db.exec('DELETE FROM policy_items');
    for (const row of rows) {
      const names = Object.keys(row);
      db.prepare(`INSERT INTO policy_items (${names.join()}) VALUES (${names.map(() => '?').join()})`).run(
        ...Object.values(row),
      );
    }
  };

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
  // Nobody can say which keys have ended, so no signature is taken either.
  const staged = await stage(x.p, setting('allow', other));
  await assert.rejects(confirm(x.p, staged), codeIs('policy_blocked'));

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
  await confirm(x.p, staged);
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
