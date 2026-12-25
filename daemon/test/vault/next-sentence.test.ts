import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextOf, recognise } from '../../src/vault/recognise.ts';
import { held } from '../../src/vault/reader/hold.ts';

/* A password with an order behind it, and one that stands in the sentence after the one that names it. */

const taken = (text: string): string[] =>
  recognise(text)
    .filter((f) => f.field === 'password' || f.field === 'code' || f.field === 'pin')
    .map((f) => text.slice(f.start, f.start + (f.doubt?.first ?? f.end - f.start)));

const ORDERS: readonly [lead: string, orders: readonly string[]][] = [
  [
    'log in to the airline with the password ',
    [
      ' and find me a flight to Oslo',
      ' and rebook my seat',
      ' and could you compare the fares',
      ' and i want two seats',
      ', find the invoice and send it to me',
    ],
  ],
  [
    'the airline password is ',
    [
      ' and please look for a flight',
      ' and can you see what a seat costs',
      ' and let me know when you are in',
    ],
  ],
  [
    'melde dich bei der Bahn mit dem Passwort ',
    [' an und such mir einen Zug', ' an und finde eine Fahrt nach Wien', ' an'],
  ],
  ['geh mit dem Passwort ', [' rein und buche mir zwei Karten', ' rein und zeig mir die Preise']],
  ['nimm das Passwort ', [' und finde einen Zug am Montag', ' und kannst du mir die Preise zeigen']],
  [
    'entra con la contraseña ',
    [' y búscame un vuelo a Lima', ' y resérvame una mesa', ' y dime cuánto debo'],
  ],
  [
    'connecte-toi avec le mot de passe ',
    [' et trouve-moi un vol pour Nice', ' et dis-moi combien je dois', ' et cherche un train'],
  ],
  [
    'entra con la password ',
    [' e trovami un volo per Bari', ' e prenota un tavolo per due', ' e dimmi quanto devo'],
  ],
  ['entra com a senha ', [' e procura um voo para o Porto', ' e mostra as faturas']],
  ['log in met het wachtwoord ', [' en zoek een vlucht naar Rome', ' en boek een tafel voor twee']],
];
const VALUES = ['Kestrel-88', 'copperkettle', 'Tundra7', 'marmalade'];

test('intake.order_behind: none of an order goes with the password before it, in seven languages', () => {
  for (const [lead, orders] of ORDERS)
    for (const value of VALUES)
      for (const order of orders) {
        const text = lead + value + order;
        const [f, ...more] = recognise(text).filter((x) => x.field === 'password');
        assert.deepEqual([f && text.slice(f.start, f.end), more.length], [value, 0], text);
      }
});

test('intake.order_behind: what is said of the password is none of it either', () => {
  for (const [text, value] of [
    ['with the password hazelnut you can get in and then compare the prices', 'hazelnut'],
    ['the password hazelnut works there, so search for a table for four', 'hazelnut'],
    ['type the password copperkettle in and open the invoices', 'copperkettle'],
    ['gib das Passwort Kastanie ein und öffne die Rechnung', 'Kastanie'],
  ] as const)
    assert.deepEqual(taken(text), [value], text);
  for (const text of [
    'the password manager works again',
    'the password reset works, so search for a table',
    'the password field works in every browser',
  ])
    assert.deepEqual(taken(text), [], text);
});

const NAMED = [
  'I have a new password for https://airfare.example. It is V.',
  'I got a new password for airfare.example today. This is it: V',
  "There is a new password for the shop. It's V.",
  'i changed my password for the bank. it is V',
  'My password for https://airfare.example has changed. From today on it is V.',
  'The password for airfare.example was changed. Now it is V.',
  'The password for airfare.example was changed. The new one is V.',
  'New password for the club site! It is V, log in and book a court.',
  'I have a new password for airfare.example. It is V and please find me a flight.',
  'I have a new password for the shop\nIt is V',
  'Ich habe ein neues Passwort für https://airfare.example. Es ist V.',
  'Ich habe das Passwort der Bank geändert. Es lautet jetzt V.',
  'Tengo una contraseña nueva para https://airfare.example. Es V.',
  'He cambiado la contraseña del banco. Ahora es V.',
  "J'ai un nouveau mot de passe pour https://airfare.example. C'est V.",
  'Ho una nuova password per airfare.example. È V.',
  'Tenho uma senha nova para airfare.example. É V.',
  'Ik heb een nieuw wachtwoord voor airfare.example. Het is V.',
];
test('intake.next_sentence: a new password whose sentence ends before it, in seven languages', () => {
  for (const form of NAMED)
    for (const value of VALUES) {
      const text = form.replace(/V(?=\W|$)/, value);
      assert.deepEqual(taken(text), [value], text);
    }
  for (const [text, value] of [
    ['I set a new PIN for the card. It is 4471.', '4471'],
    ['We have a new door code. It is 90817.', '90817'],
    ['Wir haben einen neuen Türcode. Er lautet 90817.', '90817'],
  ] as const)
    assert.deepEqual(taken(text), [value], text);
});

test('intake.next_sentence: what is said of the new one is no value', () => {
  for (const text of [
    'I have a new password for https://airfare.example. It is in my notes.',
    'I have a new password for https://airfare.example. It is stronger than the old one.',
    'I have a new password for the shop. It is time to test the login.',
    'I have a new password for the shop. It is Monday so do it today.',
    'I have a new password for the shop. It is weird.',
    'I have a new password for the shop. It is complicated, sorry.',
    'I need a new password for airfare.example. It is annoying.',
    'Do I have a new password for the shop? It is copperkettle blue on their page.',
    'I set a new PIN for the card. It is easier to remember.',
    'We have a new door code. It is on the card in the kitchen.',
    'We have a new door code. It is 7 degrees outside.',
    'They sent me a new password. It is only good for one day.',
    'I have a new password for the club. It is https://club.example that wants it.',
    'Ich habe ein neues Passwort für die Bank. Es ist länger als das alte.',
    'Ich habe ein neues Passwort für die Bank. Es kommt per Post.',
    'Tengo una contraseña nueva para el club. Es muy larga.',
    "J'ai un nouveau mot de passe pour la banque. C'est plus sûr.",
    'I have a new laptop from https://airfare.example. It is silver.',
  ])
    assert.deepEqual(taken(text), [], text);
});

test('intake.order_behind: an order is no second secret, for code and for what the reader is asked about', () => {
  const text = 'here the password pomegranate and off you go, two adults to Porto';
  assert.ok(!taken(text).some((v) => v.includes('Porto')), taken(text).join());
  const other = 'Heron41x is what I changed the rail password to, now get me to Leeds';
  assert.ok(!taken(other).some((v) => v.includes('Leeds')), taken(other).join());
  for (const order of ['cancel august please', 'book me a table'])
    for (const join of [', ', ' and ']) {
      const said = `The new password is pomegranate${join}${order}`;
      const asked = held(said, recognise(said), 'ask', { isKnown: true });
      assert.deepEqual(
        asked.map((p) => said.slice(p.start, p.end)),
        [],
        said,
      );
    }
});

test('reader.places: words in the sentence after a new password wait for the reader, and no longer than it', () => {
  const text = 'I have a new password for the shop. It is purple monkey dishwasher.';
  const said = (how: 'late' | 'unread'): string[] =>
    held(text, recognise(text), how).map((p) => text.slice(p.start, p.end));
  assert.ok(said('late').includes('purple monkey dishwasher'), said('late').join());
  assert.deepEqual(said('unread'), []);
});

test('intake.next_sentence: the same in two messages', () => {
  const after = (before: string, text: string): string[] =>
    recognise(text, contextOf(before, [])).map((f) => text.slice(f.start, f.end));
  const NEW = 'I have a new password for https://airfare.example.';
  for (const [before, text, value] of [
    [NEW, 'It is Kestrel-88.', 'Kestrel-88'],
    [NEW, 'it is marmalade', 'marmalade'],
    [NEW, 'Kestrel-88', 'Kestrel-88'],
    [NEW, 'its Tundra7 and find me a flight', 'Tundra7'],
    ['Ich habe ein neues Passwort für die Bank', 'Es ist Kastanie7', 'Kastanie7'],
    ['they changed the door code', 'it is 90817 now', '90817'],
  ] as const)
    assert.deepEqual(after(before, text), [value], text);
  for (const text of [
    'It is in my notes.',
    'it is weird',
    'find me a flight on friday',
    'it is time to go',
    'thanks',
    'It is 14:30 already',
  ])
    assert.deepEqual(after(NEW, text), [], text);
});
