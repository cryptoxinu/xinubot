import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  confirmedAudience,
  isKnown,
  parseHandle,
  sameHandle,
  shownHandle,
} from '../../src/connectors/shared/handles.ts';
import { type PeopleContext, StoredPeople } from '../../src/memory/people.ts';
import { handleOf } from '../../src/policy/case.ts';
import { isAmong } from '../../src/voices/addresses.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';

const peopleAt = (p: PolicyTest, own: string[] = []): StoredPeople =>
  new StoredPeople({ clock: p.clock, newId: p.newId, own: () => own, divided: () => undefined });
const mail = (s: string): string | null => parseHandle('email', s)?.value ?? null;

test('handles.local_part: capitals make no other address, and a dot or a tag before the @ does', () => {
  for (const same of [' Ann.Lee@Firm.EXAMPLE ', 'ann.lee@firm.example', 'ANN.LEE@FIRM.EXAMPLE']) {
    assert.equal(mail(same), 'ann.lee@firm.example');
    // The policy holds the same two for one.
    assert.equal(handleOf(same), mail(same));
  }
  assert.notEqual(mail('annlee@firm.example'), mail('ann.lee@firm.example'));
  assert.notEqual(mail('ann+x@firm.example'), mail('ann@firm.example'));
  const [a, b] = [parseHandle('email', 'ann@Firm.example'), parseHandle('email', 'ann@firm.EXAMPLE')];
  assert.ok(a !== null && b !== null && sameHandle(a, b));
  for (const bad of [
    ...['', '@', 'ann', 'ann@', '@firm.example', 'ann@firm', 'ann@.example', 'ann@firm..example'],
    ...['ann lee@firm.example', 'a@b@firm.example', '<ann@firm.example>', 'ann,bob@firm.example'],
    ...['ann@firm.example.', 'ann@[127.0.0.1]', `${'a'.repeat(65)}@firm.example`, 'ann@fi rm.example'],
    ...['ann\u200b@firm.example', 'ann@firm.example\r\nBcc: x@y.example'],
    // An address of the web is no name of a host, and what its reader would undo or leave out is not left out here.
    ...[
      'ann@firm.example/evil.example',
      'ann@firm.example\\evil',
      'ann@firm.example?x',
      'ann@firm.example#x',
    ],
    ...['ann@firm%2eexample', 'ann@firm.example:25'],
  ])
    assert.equal(mail(bad), null, JSON.stringify(bad));
});

test('handles.local_part: a domain of other letters is shown in both of its forms', () => {
  const h = parseHandle('email', 'info@münchen.example');
  assert.equal(h?.value, 'info@xn--mnchen-3ya.example');
  assert.equal(h === null ? '' : shownHandle(h), 'info@xn--mnchen-3ya.example (münchen.example)');
  // Letters of another alphabet that look the same.
  const fake = parseHandle('email', 'billing@аррӏе.example');
  assert.match(fake === null ? '' : shownHandle(fake), /^billing@xn--/);
});

test('handles.local_part: a number of a telephone has one form, and an id of a chat is as it is given', () => {
  const phone = (s: string): string | null => parseHandle('phone', s)?.value ?? null;
  for (const same of ['+44 7700 900123', '0044 7700/900-123', '+44 (7700) 90 01 23'])
    assert.equal(phone(same), '+447700900123');
  for (const bad of ['07700 900123', `+0${'7700900123'}`, '+44', 'call me', '+447700900123901234'])
    assert.equal(phone(bad), null, bad);
  assert.equal(parseHandle('slack_conversation', 'C01ABC')?.value, 'C01ABC');
  assert.equal(parseHandle('text_chat', 'iMessage;-;+447700900123')?.value, 'iMessage;-;+447700900123');
});

test('handles.person: a stranger becomes one person of the space, the owner none, and nobody is joined', async (t) => {
  const p = await policyStart(t);
  const ctx: PeopleContext = { space: 'work', privateSources: ['acc_1/t-1'] };
  const people = peopleAt(p, ['Sam@firm.example', 'sam@old.example']);
  const person = (address: string, name: string | null = null, c = ctx): string | null => {
    const h = parseHandle('email', address);
    assert.ok(h !== null);
    return p.tx((x) => people.ensure(x, c, h, name, 'untrusted')?.entityId ?? null);
  };
  for (const own of ['Sam@firm.example', 'sam@FIRM.example', 'Sam@old.example'])
    assert.equal(person(own), null);
  const ann = person('Ann.Lee@firm.example', 'Ann Lee');
  assert.ok(ann !== null);
  assert.equal(person('Ann.Lee@FIRM.example', 'Somebody else'), ann);
  assert.equal(person('ann.lee@firm.example', 'Somebody else'), ann);
  assert.notEqual(person('annlee@firm.example', 'Ann Lee'), ann);
  assert.notEqual(person('Ann.Lee@firm.example', 'Ann', { ...ctx, space: 'personal' }), ann);
  // One address inside of another is somebody else.
  assert.notEqual(person('n.Lee@firm.example'), ann);
  const [row] = p.read((r) => r.prepare('SELECT * FROM entities WHERE id = ?').all([ann]));
  assert.deepEqual(
    [row?.['name'], row?.['origin'], row?.['audience'], row?.['audience_confirmed']],
    ['Ann Lee', 'untrusted', null, 0],
  );
  assert.deepEqual(JSON.parse(String(row?.['labels'])), {
    ...{ spaces: ['work'], private: true, untrusted: true, privateSources: ['acc_1/t-1'] },
  });
});

test('handles.known: only the owner and what was sent make somebody known, and only they name an audience', async (t) => {
  const p = await policyStart(t);
  const ctx = { space: 'work' };
  const h = parseHandle('email', 'dana@firm.example');
  assert.ok(h !== null);
  const known = (space = 'work'): boolean => p.read((r) => isKnown(r, space, h.value));
  const id = p.tx((t2) => peopleAt(p).ensure(t2, ctx, h, 'Dana', 'untrusted'))?.entityId ?? '';
  assert.equal(known(), false);
  // A mail of a bot proves nothing about whom the owner knows.
  p.tx((x) => p.port('contactsSent').record(x, p.mail, h.value, p.clock.now(), 'bot'));
  assert.equal(known(), false);
  p.known(p.mail, 'Dana@Firm.example');
  assert.deepEqual([known(), known('personal')], [true, false]);
  // Another mailbox is behind the account now, and its owner may never have written there.
  p.tx((x) => x.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([p.mail]));
  assert.equal(known(), false);
  const audience = (): string | null => p.read((r) => confirmedAudience(r, 'work', h.value));
  p.tx((x) => x.prepare("UPDATE entities SET audience = 'investors' WHERE id = ?").run([id]));
  assert.equal(audience(), null, 'nobody has confirmed it');
  p.tx((x) => x.prepare('UPDATE entities SET audience_confirmed = 1 WHERE id = ?').run([id]));
  assert.equal(audience(), 'investors');
});

test('handles.known: a domain in its own letters and its plain name are one for everything here', async (t) => {
  const p = await policyStart(t);
  const forms = ['Info@M\u00fcnchen.example', 'info@xn--mnchen-3ya.example'] as const;
  for (const form of forms) assert.equal(handleOf(form), forms[1]);
  assert.ok(isAmong([forms[0]], forms[1]) && isAmong([forms[1]], forms[0]));
  for (const [n, [written, asked]] of [forms, forms.toReversed()].entries()) {
    const space = ['work', 'personal'][n] ?? '';
    p.tx((x) =>
      x
        .prepare(
          `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
           VALUES (?, ?, 'person', 'The office', ?, 'investors', 1, 'owner', '{}', ?)`,
        )
        .run([p.newId('ent'), space, JSON.stringify([written]), p.clock.now()]),
    );
    const seen = p.read((r) => [isKnown(r, space, asked ?? ''), confirmedAudience(r, space, asked ?? '')]);
    assert.deepEqual(seen, [true, 'investors'], `${written} asked as ${asked}`);
  }
});

test('handles.known: an entry that somebody wrote with capitals is found, and an id keeps its own', async (t) => {
  const p = await policyStart(t);
  const id = p.newId('ent');
  p.tx((x) =>
    x
      .prepare(
        `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
         VALUES (?, 'work', 'person', 'Dana', ?, 'investors', 1, 'owner', ?, ?)`,
      )
      .run([
        id,
        JSON.stringify(['Dana.Reed@Firm.example', { value: 'C01ABC' }]),
        JSON.stringify({ spaces: ['work'], private: true, untrusted: false, privateSources: [] }),
        p.clock.now(),
      ]),
  );
  const seen = (handle: string): [boolean, string | null] =>
    p.read((r) => [isKnown(r, 'work', handle), confirmedAudience(r, 'work', handle)]);
  for (const is of ['dana.reed@firm.example', 'DANA.REED@firm.example', 'C01ABC'])
    assert.deepEqual(seen(is), [true, 'investors'], is);
  for (const not of ['reed@firm.example', 'danareed@firm.example', 'c01abc'])
    assert.deepEqual(seen(not), [false, null], not);
  const dana = parseHandle('email', 'dana.reed@firm.example');
  assert.ok(dana !== null);
  const ctx = { space: 'work' };
  assert.equal(p.tx((x) => peopleAt(p).ensure(x, ctx, dana, null, 'untrusted'))?.entityId, id);
  // The row is kept for a split alone once it was joined to somebody, and speaks for nobody.
  const other = parseHandle('email', 'dana@post.example');
  assert.ok(other !== null);
  const stands = p.tx((x) => peopleAt(p).ensure(x, ctx, other, 'Dana', 'untrusted'))?.entityId ?? '';
  p.tx((x) => x.prepare('UPDATE entities SET merged_into = ? WHERE id = ?').run([stands, id]));
  assert.deepEqual(seen('dana.reed@firm.example'), [false, null]);
});
