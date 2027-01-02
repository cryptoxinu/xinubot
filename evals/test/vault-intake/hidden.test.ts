import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Marked, isMissed, judge, tell } from '../../vault-intake/hidden.ts';

const at = (text: string, value: string, more: Partial<Marked> = {}): Marked => {
  const start = text.indexOf(value);
  return { start, end: start + value.length, kind: 'login', must: true, ...more };
};
const took = (...said: string[]) => ({
  vault: [{ kind: 'login', by: 'word', fields: {}, said }],
  dropped: [],
});
const NOTHING = { vault: [], dropped: [] };

test('hidden: a value is whole, over, in part or missed', () => {
  const text = 'the mail password is Reed+Pond7!! and lunch is at one';
  const values = [at(text, 'Reed+Pond7!!')];
  const fate = (...said: string[]) =>
    judge(text, values, took(...said)).values.map((v) => [v.fate, isMissed(v)]);
  assert.deepEqual(fate('Reed+Pond7!!'), [['whole', false]]);
  assert.deepEqual(fate('Reed+Pond7!! and lunch'), [['over', false]]);
  // Two signs that are left make a wrong password in the vault. The gate looks at letters and digits alone.
  assert.deepEqual(fate('Reed+Pond7'), [['part', false]]);
  assert.deepEqual(fate('Pond7!!'), [['part', true]]);
  assert.deepEqual(
    judge(text, values, NOTHING).values.map((v) => v.fate),
    ['missed'],
  );
  // In two pieces it is gone as well.
  assert.deepEqual(fate('Reed+', 'Pond7!!'), [['whole', false]]);
});

test('hidden: a user name may go along, and another part is one too many', () => {
  const text = 'orla / Reed+Pond7 for the pier, box 12';
  const values = [at(text, 'orla', { must: false, kind: 'user' }), at(text, 'Reed+Pond7')];
  assert.deepEqual(judge(text, values, took('orla', 'Reed+Pond7')), {
    values: [{ kind: 'login', fate: 'whole', left: '' }],
    extra: [],
  });
  assert.deepEqual(judge(text, values, took('Reed+Pond7', '12')).extra, ['12']);
  assert.deepEqual(judge('box 12', [], { vault: [], dropped: ['12'] }).extra, ['12']);
});

test('hidden: the full stop of the sentence in the password is one sign too many, and a user name beside it is none', () => {
  const text = 'log in as orla with password Reed+Pond7. thanks';
  const values = [at(text, 'orla', { must: false, kind: 'user' }), at(text, 'Reed+Pond7')];
  const fate = (password: string, said: string) =>
    judge(text, values, {
      vault: [{ kind: 'login', by: 'word', fields: { user: 'orla', password }, said: [said] }],
      dropped: [],
    }).values.map((v) => v.fate);
  assert.deepEqual(fate('Reed+Pond7', 'orla with password Reed+Pond7'), ['whole']);
  assert.deepEqual(fate('Reed+Pond7.', 'orla with password Reed+Pond7.'), ['over']);
});

test('hidden: what is told holds numbers and kinds, and no word of a message', () => {
  const text = 'the pier code is 7731';
  const line = { id: 'a.0', how: 'read' as const, ms: 5, ...NOTHING };
  const values = [at(text, '7731', { kind: 'code' })];
  const c = { id: 'a', sort: 'everyday', kind: 'code', said: [{ text, values }] };
  const lines = tell([{ c, text, line, judged: judge(text, values, line) }]);
  assert.match(lines.join('\n'), /everyday: missed 1 of 1 \(100\.0\) values, in part 0/);
  assert.doesNotMatch(lines.join('\n'), /7731|pier/);
});
