import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type PersonContext,
  confirmedAudience,
  ensurePerson,
  isKnown,
  parseHandle,
  sameHandle,
  shownHandle,
} from '../../src/connectors/shared/handles.ts';
import { policyStart } from '../support/policy-start.ts';

const mail = (s: string): string | null => parseHandle('email', s)?.value ?? null;

test('handles.local_part: an address keeps what stands before the @, and its domain has one form', () => {
  assert.equal(mail(' Ann.Lee@Firm.EXAMPLE '), 'Ann.Lee@firm.example');
  assert.notEqual(mail('Ann.Lee@firm.example'), mail('ann.lee@firm.example'));
  assert.notEqual(mail('annlee@firm.example'), mail('ann.lee@firm.example'));
  assert.notEqual(mail('ann+x@firm.example'), mail('ann@firm.example'));
  const [a, b] = [parseHandle('email', 'ann@Firm.example'), parseHandle('email', 'ann@firm.EXAMPLE')];
  assert.ok(a !== null && b !== null && sameHandle(a, b));
  for (const bad of [
    ...['', '@', 'ann', 'ann@', '@firm.example', 'ann@firm', 'ann@.example', 'ann@firm..example'],
    ...['ann lee@firm.example', 'a@b@firm.example', '<ann@firm.example>', 'ann,bob@firm.example'],
    ...['ann@firm.example.', 'ann@[127.0.0.1]', `${'a'.repeat(65)}@firm.example`, 'ann@fi rm.example'],
    ...['ann\u200b@firm.example', 'ann@firm.example\r\nBcc: x@y.example'],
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
  const ctx: PersonContext = {
    ...{ space: 'work', clock: p.clock, newId: p.newId },
    ...{ own: ['Sam@firm.example', 'sam@old.example'], privateSources: ['acc_1/t-1'] },
  };
  const person = (address: string, name: string | null = null, c = ctx): string | null => {
    const h = parseHandle('email', address);
    assert.ok(h !== null);
    return p.tx((x) => ensurePerson(x, c, h, name, 'untrusted'));
  };
  for (const own of ['Sam@firm.example', 'Sam@FIRM.example', 'sam@old.example'])
    assert.equal(person(own), null);
  const ann = person('Ann.Lee@firm.example', 'Ann Lee');
  assert.ok(ann !== null);
  assert.equal(person('Ann.Lee@FIRM.example', 'Somebody else'), ann);
  assert.notEqual(person('ann.lee@firm.example', 'Ann Lee'), ann);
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
  const ctx = { space: 'work', clock: p.clock, newId: p.newId, own: [], privateSources: [] };
  const h = parseHandle('email', 'dana@firm.example');
  assert.ok(h !== null);
  const known = (space = 'work'): boolean => p.read((r) => isKnown(r, space, h.value));
  const id = p.tx((t2) => ensurePerson(t2, ctx, h, 'Dana', 'untrusted'));
  assert.equal(known(), false);
  p.known(p.mail, h.value);
  assert.deepEqual([known(), known('personal')], [true, false]);
  const audience = (): string | null => p.read((r) => confirmedAudience(r, 'work', h.value));
  p.tx((x) => x.prepare("UPDATE entities SET audience = 'investors' WHERE id = ?").run([id]));
  assert.equal(audience(), null, 'nobody has confirmed it');
  p.tx((x) => x.prepare('UPDATE entities SET audience_confirmed = 1 WHERE id = ?').run([id]));
  assert.equal(audience(), 'investors');
});
