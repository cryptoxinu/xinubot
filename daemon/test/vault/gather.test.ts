import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secretsIn } from '../../src/redact/pattern-redactor.ts';
import { put } from '../../src/redact/edits.ts';
import { forgotten, standIn, without } from '../../src/vault/chip.ts';
import { type Gathered, gather, valueOf } from '../../src/vault/gather.ts';
import { recognise } from '../../src/vault/recognise.ts';

const things = (text: string): Gathered[] => gather([text], [recognise(text)]);
/** What a message gives, as `kind title: field=value, …`, and the text with a star for each piece. */
function read(text: string): { items: string[]; rest: string } {
  const got = things(text);
  const cut = got.flatMap((g) => g.places).sort((a, b) => b.start - a.start);
  return {
    items: got.map((g) => {
      const fields = g.fields.map((f) => `${f.name}=${valueOf(g.kind, f.name, text.slice(f.start, f.end))}`);
      return `${g.kind} ${g.title}: ${fields.join(', ')}`;
    }),
    rest: cut.reduce((s, p) => `${s.slice(0, p.start)}*${s.slice(p.end)}`, text),
  };
}

test('gather: values that belong together are one thing, with the name that the words give it', () => {
  const cases: [text: string, items: string[], rest: string][] = [
    [
      'my netflix login is sam@example.com / Trout77!x thanks',
      ['login Netflix: user=sam@example.com, password=Trout77!x'],
      'my netflix login is * thanks',
    ],
    [
      'the company card: 4111 1111 1111 1111 exp 04/29 cvv 123, please',
      ['card Company card: number=4111111111111111, expiry=04/29, code=123'],
      'the company card: *, please',
    ],
    [
      'use gym membership number 40718829',
      ['membership Gym membership number: number=40718829'],
      'use gym membership number *',
    ],
    ['the door code is 4471.', ['code Door code: code=4471'], 'the door code is *.'],
    ['Door 4471, alarm 9902', ['code Door: code=4471', 'code Alarm: code=9902'], 'Door *, alarm *'],
    ['the alarm code is four four seven one', ['code Alarm code: code=4471'], 'the alarm code is *'],
  ];
  for (const [text, items, rest] of cases) assert.deepEqual(read(text), { items, rest }, text);
});

test('gather: the same value twice is one thing, and every place of it goes', () => {
  const got = read('the gate code is 77120, so type 77120 and wait. Not 771205.');
  assert.deepEqual(got.items, ['code Gate code: code=77120']);
  assert.equal(got.rest, 'the gate code is *, so type * and wait. Not 771205.');
});

test('gather: whose it is comes from the sentence, and no name is guessed', () => {
  assert.equal(things("Dana's laptop password is Trout77!x")[0]?.person, 'Dana');
  assert.equal(things("my wife's card is 4111 1111 1111 1111")[0]?.person, 'wife');
  const [bare] = things('Trout77!x#9');
  assert.deepEqual([bare?.title, bare?.person], ['', undefined]);
});

test('chip: a stand-in is one line that the redactor leaves alone, whatever the names hold', () => {
  assert.equal(standIn('card', 'Visa', { brand: 'Visa', ending: '1111' }), '[vault: Visa ending 1111]');
  assert.equal(standIn('login', 'Netflix', { user: 'sam@example.com' }), '[vault: Netflix, sam@example.com]');
  assert.equal(standIn('code', '', {}), '[vault: Code]');
  // An app could not read half a sign.
  const long = standIn('login', `${'a'.repeat(79)}🔑 and more`, {});
  assert.equal(long, `[vault: ${'a'.repeat(79)}]`);
  const odd = standIn('login', 'A [name]\nof two lines', { user: 'a]b' });
  assert.match(odd, /^\[vault: [^\][\n]+\]$/);
  const leaky = standIn('login', 'password: Trout77!x', {});
  assert.equal(leaky, '[vault: Login]');
  assert.deepEqual(secretsIn(`Is this right? ${odd} ${leaky}`), []);
});

test('chip: ranges move with the text, and a stand-in goes back or becomes a marker', () => {
  const item = `itm_${'0'.repeat(26)}`;
  const text = 'copied: abc then VALUE and tail';
  const done = put(text, [{ start: 17, end: 22, text: '[vault: Code]' }], [{ start: 27, end: 31 }]);
  const [tail] = done.ranges;
  assert.equal(done.text.slice(tail?.start, tail?.end), 'tail');
  const ranges = [
    { ...done.places[0]!, kind: 'vault' as const, item },
    { ...tail!, kind: 'pasted' as const },
  ];
  const back = without(done.text, ranges, item, () => 'VALUE');
  assert.equal(back.text, text);
  assert.deepEqual(back.ranges, [
    { start: 17, end: 22, kind: 'kept_plain' },
    { start: 27, end: 31, kind: 'pasted' },
  ]);
  const block = { type: 'text', text: done.text, ranges };
  const event = { message: { blocks: [block], chips: [{ item, title: 'Secret name' }, { item: 'other' }] } };
  const gone = forgotten(event, item) as unknown as typeof event;
  assert.equal(gone.message.blocks[0]?.text, 'copied: abc then [vault: removed] and tail');
  assert.deepEqual(gone.message.chips, [{ item: 'other' }]);
  assert.ok(!JSON.stringify(gone).includes(item));
});

test('gather: a title names a site, a lock or a thing, and no verb, adverb or "Email"', () => {
  for (const [text, title] of [
    ['wait, the password is heron77', ''],
    ['anna said code 5512', ''],
    ['the sign says: gate code 5512', 'Gate code'],
    ['elevator needs 4471', 'Elevator'],
    ['Alarm ausschalten mit 9034', 'Alarm'],
    ['el código de la alarma ahora es 9034', 'Alarma'],
    ['Das Passwort für den Laptop haben wir auf Schneeflocke geändert', 'Laptop'],
    ['cambié la contraseña a limonada', ''],
    ['my email password is marzipan', ''],
    ['the password currently is marzipan', ''],
    ['Email password (gmail) is winterberry', 'Gmail'],
  ] as const)
    assert.equal(things(text)[0]?.title, title, text);
});
