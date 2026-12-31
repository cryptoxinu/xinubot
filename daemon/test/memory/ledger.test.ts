import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Origin } from '@xinu/proto';
import { absolute, firstDay, rangeIn, withIsoDays } from '../../src/memory/dates.ts';
import { PREDICATES, predicateKey } from '../../src/memory/predicates.ts';
import { digests, keyText, putTombstone } from '../../src/memory/tombstones.ts';
import { ledgerLab } from '../support/memory-lab.ts';
import { codeIs, fake } from '../support/temp-store.ts';

const ORIGINS: Origin[] = ['owner', 'agent', 'untrusted', 'imported', 'system'];

test('facts.matrix: every pair of origins, one after the other under one key', (t) => {
  const s = ledgerLab(t);
  for (const first of ORIGINS)
    for (const then of ORIGINS) {
      const subject = `${first} ${then}`;
      const a = s.keep({
        subject,
        origin: first,
        value: 'old',
        ...(first === 'owner' ? {} : { direct: true }),
      });
      s.clock.set(1);
      // One of the owner's ends only when it is named, and one of anybody else by the key alone.
      const instead = first === 'owner' && then === 'owner' ? { instead: a.id } : {};
      const b = s.keep({ subject, origin: then, value: 'new', ...instead });
      const open = s.facts(`subject = '${subject}' AND valid_to IS NULL`);
      const names = `${first} then ${then}`;
      if (then === 'owner') {
        assert.deepEqual([b.status, b.replaced], ['applied', a.id], names);
        assert.deepEqual([open.map((f) => f.value), open[0]?.origin], [['new'], 'owner'], names);
        const old = s.facts(`id = '${a.id}'`)[0];
        assert.deepEqual([old?.supersededBy, old?.validTo === null], [b.id, false], names);
      } else {
        assert.equal(b.status, 'queued', names);
        assert.deepEqual(
          open.map((f) => f.value),
          ['old'],
          names,
        );
        const row = s.store.readTx((r) => r.prepare('SELECT * FROM proposals WHERE id = ?').get([b.id]));
        assert.deepEqual([row?.['contradicts'], row?.['origin']], [a.id, then], names);
        assert.equal(row?.['tainted'], ['untrusted', 'imported'].includes(then) ? 1 : 0, names);
      }
    }
});

test('facts.beside: what is not of the owner waits also beside a fact of the owner in another scope', (t) => {
  const s = ledgerLab(t);
  const own = s.keep({ value: 'partner' });
  const other = s.keep({ value: 'clerk', scope: 'thread:thr_1', origin: 'agent', direct: true });
  assert.equal(other.status, 'queued');
  const elsewhere = s.keep({
    ...{ value: 'clerk', scope: 'space:personal', space: 'personal', origin: 'agent', direct: true },
  });
  assert.equal(elsewhere.status, 'applied', 'the other space is another world');
  assert.equal(s.facts(`id = '${own.id}'`)[0]?.validTo, null);
});

test('facts.same: said three times, in other casing and with another way to write the day, it is one row', (t) => {
  const s = ledgerLab(t);
  const said = ['on 3 May', 'On 2027-05-03', 'on May 3rd, 2027'];
  const kept = said.map((value) => s.keep({ predicate: 'birthday', value }));
  assert.deepEqual(
    kept.map((k) => k.status),
    ['applied', 'duplicate', 'duplicate'],
  );
  assert.equal(s.facts().length, 1);
});

test('facts.same: what came from elsewhere is the owner’s own as soon as they say it, and only then', (t) => {
  const s = ledgerLab(t);
  const about = { predicate: 'hobby', value: 'rowing' };
  // Brought by an import, and one to which the owner has only said yes.
  for (const [subject, origin] of [
    ['Nora Blum', 'imported'],
    ['Idris Kane', 'owner'],
  ] as const) {
    const brought = s.keep({ ...about, subject, origin, source: 'prp_1', direct: true });
    assert.equal(brought.status, 'applied');
    const unsure = s.keep({ ...about, subject, origin: 'agent', source: 'msg_1', direct: true });
    assert.deepEqual([unsure.status, unsure.id], ['duplicate', brought.id]);
    const said = s.keep({ ...about, subject, source: 'msg_2' });
    assert.deepEqual([said.status, said.replaced], ['applied', brought.id]);
    const open = s.facts(`subject = '${subject}' AND valid_to IS NULL`);
    assert.deepEqual(
      open.map((f) => [f.id, f.origin, f.source]),
      [[said.id, 'owner', 'msg_2']],
    );
    assert.equal(
      s.keep({ ...about, subject, source: 'msg_3' }).status,
      'duplicate',
      'their own word already',
    );
  }
});

test('facts.history: what is stated as over leaves the row in force alone', (t) => {
  const s = ledgerLab(t);
  s.keep({ subject: 'owner', predicate: 'uses/office', value: 'the south office' });
  const at = s.clock.now();
  s.keep({ subject: 'owner', predicate: 'uses/office', value: 'the north office', validTo: at });
  assert.deepEqual(
    s.facts('valid_to IS NULL').map((f) => f.value),
    ['the south office'],
  );
  assert.equal(s.facts().length, 2);
});

test('facts.forgotten: only a new statement of the owner brings back what was forgotten', (t) => {
  const s = ledgerLab(t);
  const f = s.fact({ value: 'Partner.', origin: 'agent', direct: true });
  s.store.tx((tx) => {
    const digest = digests(tx);
    const match = { refs: [], keyDigests: [digest(keyText(f))], valueDigests: [digest('partner')] };
    putTombstone(tx, { id: s.newId('tmb'), kind: 'fact', match, reason: 'asked', mode: 'suppress', at: 1 });
  });
  for (const origin of ['agent', 'untrusted', 'imported', 'system'] as const)
    assert.throws(() => s.keep({ value: 'partner', origin }), codeIs('conflict'), origin);
  assert.equal(s.keep({ value: 'partner' }).status, 'applied');
});

test('facts.secret: no secret becomes a fact, nor does a sensitive thing of the owner scope', (t) => {
  const s = ledgerLab(t);
  const secrets = [fake('sk-ant-api03-', 60), `password: ${fake('', 14)}`, 'my passcode is 482913'];
  for (const value of secrets) assert.throws(() => s.keep({ value }), codeIs('invalid_argument'), value);
  const door = (): unknown => s.keep({ subject: 'garage', predicate: 'door code', value: '4821' });
  assert.throws(door, codeIs('invalid_argument'));
  assert.throws(() => s.keep({ scope: 'owner', space: null, sensitive: true }), codeIs('invalid_argument'));
  assert.deepEqual(s.facts(), []);
});

test('audience.sticky: what the owner said of a row holds until the owner says otherwise, and has an undo', (t) => {
  const s = ledgerLab(t);
  const { id } = s.keep({ predicate: 'salary', value: '900 a week', knownTo: ['one'] });
  const known = (): unknown => {
    const f = s.facts(`id = '${id}'`)[0];
    return [f?.knownTo, f?.knownBy];
  };
  const change = <T>(fn: (tx: Parameters<Parameters<typeof s.store.tx>[0]>[0]) => T): T => s.store.tx(fn);
  s.keep({
    predicate: 'salary',
    value: '900 a WEEK',
    knownTo: ['two'],
    source: 'msg_again',
    runId: 'run_again',
  });
  const by = s.store.readTx((r) =>
    r.prepare("SELECT run_id, target ->> 'messageId' AS said FROM memory_audit WHERE op = 'audience'").get(),
  );
  assert.deepEqual({ ...by }, { run_id: 'run_again', said: 'msg_again' }, 'with whose words');
  assert.deepEqual(known(), [['one', 'two'], 'told_again']);
  const { auditId } = change((tx) => s.ledger.audience(tx, [id], { to: 'bot', bot: 'one' }, 'owner'));
  assert.deepEqual(known(), [['one'], 'owner']);
  change((tx) => s.ledger.widen(tx, [id], ['three'], 'asked'));
  s.keep({ predicate: 'salary', value: '900 a week', knownTo: ['two'] });
  assert.deepEqual(known(), [['one'], 'owner'], 'no rule changes it');
  change((tx) => s.ledger.undoAudience(tx, auditId));
  assert.deepEqual(known(), [['one', 'two'], 'told_again']);
  assert.throws(() => change((tx) => s.ledger.undoAudience(tx, auditId)), codeIs('conflict'));
  change((tx) => s.ledger.audience(tx, [id], { to: 'all' }, 'owner'));
  s.keep({ predicate: 'salary', value: '950 a week', knownTo: ['one'], instead: id });
  assert.deepEqual(
    s.facts('valid_to IS NULL').map((f) => [f.value, f.knownTo, f.knownBy]),
    [['950 a week', null, 'owner']],
  );
});

test('audience.one_writer: no code but the ledger names the column', async () => {
  const { globSync, readFileSync } = await import('node:fs');
  const cwd = join(import.meta.dirname, '../../src');
  const writers = globSync('**/*.ts', { cwd }).filter((f) =>
    // An import has a column of its own of that name.
    /UPDATE (?!imports\b)[^;`'"]*SET[^;`'"]*known_(?:to|by) *=/.test(readFileSync(join(cwd, f), 'utf8')),
  );
  assert.deepEqual(writers, ['memory/ledger.ts']);
});

test('dates: code reads the days in what people say', () => {
  assert.equal(absolute('the last Friday of the month', '2027-01-15'), 'the last Friday of the month');
  assert.equal(absolute('next Monday of all days', '2027-01-15'), 'next Monday of all days');
  const today = '2027-03-03'; // a Wednesday
  for (const [said, is] of [
    ['it is tomorrow', 'it is 2027-03-04'],
    ['on Friday at nine', 'on 2027-03-05 at nine'],
    ['last Monday', '2027-03-01'],
    ['next wednesday', '2027-03-10'],
    ['in 2 weeks', '2027-03-17'],
  ] as const)
    assert.equal(absolute(said, today), is);
  for (const [said, is] of [
    ['3 May', '2027-05-03'],
    ['February 2nd', '2028-02-02'],
    ['the 14th of June 2026', 'the 2026-06-14'],
    ['31 February', '31 February'],
    ['May I ask', 'May I ask'],
  ] as const)
    assert.equal(withIsoDays(said, today), is);
  assert.equal(firstDay('I will send it by 12 March', today), '2027-03-12');
  assert.equal(firstDay('I will send it', today), null);
  assert.deepEqual(rangeIn('what did we say last month', today), { from: '2027-02-01', to: '2027-02-28' });
  assert.deepEqual(rangeIn('the trip last summer', today), { from: '2026-06-01', to: '2026-08-31' });
  assert.deepEqual(rangeIn('in October', today), { from: '2026-10-01', to: '2026-10-31' });
  assert.equal(rangeIn('what is the fee', today), null);
});

test('predicates: a synonym is its predicate, and no word stands for two of them', () => {
  assert.equal(predicateKey('Boss', 'x'), 'reports_to');
  assert.equal(predicateKey('allergic to/Peanut Butter', 'x'), 'allergic_to/peanut_butter');
  assert.equal(predicateKey('lease renewal', 'x'), 'lease_renewal');
  assert.equal(new Set(PREDICATES.map((p) => p.slug)).size, PREDICATES.length);
  assert.ok(PREDICATES.every((p) => !(p.everywhere && p.sensitive !== null)));
});

test('facts.guess: an uncertain repetition with a reason cannot renew a restored fact', (t) => {
  const s = ledgerLab(t);
  const home = { predicate: 'lives_in', value: 'Porto' };
  const { id } = s.keep(home);
  s.store.tx((tx) => s.ledger.audit(tx, { op: 'in_doubt', target: id, origin: 'system' }));
  s.clock.set(1);
  const guess = s.keep({ ...home, unsure: true, reason: 'I might move back', source: 'msg_2' });
  assert.deepEqual(guess, { status: 'duplicate', id });
  assert.equal(s.facts().length, 1);
});
