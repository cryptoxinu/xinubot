import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognise } from '../../src/vault/recognise.ts';
import { chipsOf, vaultLab } from '../support/vault-lab.ts';

/*
 * A password without quotes and what follows it (TK-4). `ends`: the value is over and a job begins. `goes`: nobody but
 * its owner can say whether the words behind the "and" belong to it.
 */

const LANGUAGES = [
  {
    lead: ['log into point.me with the password ', 'the hulu password is ', 'sign in, password '],
    one: ['marmaladejar7', 'marmaladejar', 'blue heron', 'sunny side up'],
    joins: [' and ', ' and then ', ' then ', ', then ', ', ', ' and also please '],
    jobs: ['check award fares', 'download the invoice', 'compare them all', 'send me the statement'],
    and: ' and ',
    pairs: ['salt pepper', 'fish chips', 'thunder lightning'],
  },
  {
    lead: ['melde dich bei hulu an mit dem Passwort ', 'das hulu Passwort ist ', 'geh ins Portal, Passwort '],
    one: ['marmeladenglas7', 'marmeladenglas', 'blauer Reiher'],
    joins: [' und ', ' und dann ', ' dann ', ', dann ', ' und bitte '],
    jobs: ['prüfe die Flüge', 'lade die Rechnung herunter', 'schick mir den Auszug'],
    and: ' und ',
    pairs: ['Salz Pfeffer', 'Blitz Donner'],
  },
  {
    lead: ['entra en hulu con la contraseña ', 'la contraseña de hulu es '],
    one: ['mermelada7', 'garza azul'],
    joins: [' y ', ' y luego ', ' luego ', ', luego ', ' y después '],
    jobs: ['revisa las tarifas', 'descarga la factura', 'envía el extracto'],
    and: ' y ',
    pairs: ['sal pimienta', 'trueno relámpago'],
  },
];

const secret = (text: string) => {
  const found = recognise(text).filter((f) => f.field === 'password');
  assert.equal(found.length, 1, JSON.stringify([text, found]));
  return found[0]!;
};

test('intake.job_behind: an unquoted password ends where a job begins, in three languages', () => {
  let made = 0;
  for (const { lead, one, joins, jobs, and } of LANGUAGES)
    for (const a of lead)
      for (const value of one)
        for (const join of joins)
          for (const job of jobs) {
            const text = `${a}${value}${join}${job}`;
            const f = secret(text);
            assert.equal(text.slice(f.start, f.end), value, text);
            // One plain word before "and check": "live and let die" looks the same (LC-26).
            const isSure = /\d/.test(value) || join !== and;
            assert.deepEqual(f.doubt, value.includes(' ') || !isSure ? {} : undefined, text);
            made++;
          }
  assert.ok(made > 400, String(made));
});

test('intake.end_in_doubt: words behind an "and" that are no job go too, and the shorter reading is marked', () => {
  for (const { lead, pairs, and } of LANGUAGES)
    for (const a of lead.filter((x) => /(?:is|ist|es) $/.test(x)))
      for (const pair of pairs) {
        const value = pair.replace(' ', and);
        const text = a + value;
        const f = secret(text);
        assert.equal(text.slice(f.start, f.end), value, text);
        assert.deepEqual(f.doubt, { first: value.indexOf(' ') }, text);
      }
});

test('intake: a password of several words is taken from its first word, and marks around it are no doubt', () => {
  const open = 'password open sesame forty two';
  const f = secret(open);
  assert.deepEqual([open.slice(f.start, f.end), f.doubt], ['open sesame forty two', {}]);
  const quoted = 'log in with password "open the door and run" and check the mail';
  const q = secret(quoted);
  assert.deepEqual([quoted.slice(q.start, q.end), q.doubt], ['open the door and run', undefined]);
});

test('intake: what is said of a password before a job is no password', () => {
  for (const text of [
    'use the password I gave you and check the fares',
    'log in with the password from the vault and get the invoice',
    'enter the password again and then click next',
    'use the same password there and check it',
    'with the password reset link and then open the page',
    'mit dem Passwort aus dem Tresor und prüfe die Flüge',
    'Passwort zurücksetzen und dann schick mir den Link',
    'con la contraseña guardada y luego descarga la factura',
  ])
    assert.deepEqual(recognise(text), [], text);
});

test('intake: in doubt both readings are kept, the bot can ask, and no word of them stays', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const { messageId } = await x.say(thread, 'the hulu password is salt and pepper');
  assert.equal(x.text(messageId), 'the hulu password is [vault: Hulu, end in doubt]');
  const [item] = x.items();
  assert.deepEqual(item?.fields(), { password: 'salt', longer: 'salt and pepper' });
  assert.deepEqual(chipsOf(x, messageId)[0]?.hint, { doubtful: true, edge: 'words' });
  assert.ok(!x.database().includes('pepper'));

  const job = await x.say(thread, 'log into hulu with the password marmaladejar7 and check award fares');
  assert.match(
    x.text(job.messageId),
    /^log into hulu with the password \[vault: [^\]]+\] and check award fares$/,
  );
  assert.ok(!x.text(job.messageId).includes('in doubt'), 'the new value is in no doubt');
});

test('intake: a plain word before what looks like a job is marked, as the password can go on (LC-26)', async (t) => {
  const x = await vaultLab(t);
  for (const [value, rest] of [
    ['live', 'and let die'],
    ['seek', 'and find me'],
    ['love', 'and turn blue'],
  ] as const) {
    const { messageId } = await x.say(x.g.thread(), `my netflix password is ${value} ${rest}`);
    assert.match(
      x.text(messageId),
      new RegExp(`^my netflix password is \\[vault: Netflix[^\\]]*, end in doubt\\] ${rest}$`),
    );
  }
});

test('intake: the same value once more goes as well, in its shorter reading too (LC-27)', async (t) => {
  const x = await vaultLab(t);
  for (const again of ['marmalade jar', 'marmalade jar and socks']) {
    const { messageId } = await x.say(
      x.g.thread(),
      `the hulu password is marmalade jar and socks. again: ${again}`,
    );
    assert.doesNotMatch(x.text(messageId), /marmalade|jar|socks/, again);
    assert.match(x.text(messageId), / again: \[vault: Hulu[^\]]*\]$/);
  }
  assert.deepEqual(x.items()[0]?.fields(), {
    password: 'marmalade jar',
    longer: 'marmalade jar and socks',
  });
});
