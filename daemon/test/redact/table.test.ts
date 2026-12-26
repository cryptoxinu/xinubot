import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { RedactKind } from '../../src/ports.ts';
import { moveOffset } from '../../src/redact/edits.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { fake, randomFrom } from '../support/temp-store.ts';
import { CODES, LETTERS, NO_CODES, PLACES, SECRETS, placed } from '../support/secrets.ts';

const redactor = new PatternRedactor();

test('redact.table: each form is found by its kind, wherever it stands, and what is left holds nothing to find', () => {
  for (const { name, kind, text, secret } of SECRETS) {
    for (const around of [text, `Hi, ${text}`, `(${text})\nthanks`, `one\n${text} and more words`]) {
      const { text: out, hits } = redactor.redact(around);
      assert.ok(!out.includes(secret), `${name}: ${out.replace(secret, '<secret>')}`);
      assert.deepEqual([...new Set(hits.map((h) => h.kind))], [kind], name);
      assert.deepEqual(redactor.redact(out), { text: out, hits: [], edits: [] }, `${name}, twice`);
    }
  }
  const kinds = new Set<RedactKind>(SECRETS.map((s) => s.kind));
  assert.equal(kinds.size, 6);
});

test('redact.table: a header, a field, a command or a link gives its secret away, whatever it looks like', () => {
  assert.match(LETTERS, /^[a-z]{23}$/);
  for (const [kind, place] of PLACES) {
    for (const secret of [LETTERS, LETTERS.toUpperCase(), fake('', 23, 12)]) {
      const text = placed(place, secret);
      const { text: out, hits } = redactor.redact(text);
      assert.ok(!out.includes(secret), `${place}: still there`);
      assert.deepEqual([...new Set(hits.map((h) => h.kind))], [kind], place);
      assert.deepEqual(redactor.redact(out), { text: out, hits: [], edits: [] }, `${place}, twice`);
    }
  }
  // What stands around it stays, so that the sentence can still be read.
  assert.equal(
    redactor.redact(`curl -H "Authorization: Bearer ${LETTERS}" https://example.com/v1`).text,
    'curl -H "Authorization: Bearer [removed: token]" https://example.com/v1',
  );
  const bot = `https://api.telegram.org/bot123456789:${fake('', 35)}/getMe`;
  assert.equal(redactor.redact(bot).text, 'https://api.telegram.org/bot[removed: token]/getMe');
});

test('redact.table: a random id is no card, also when its first digits would pass as one', () => {
  for (const id of ['41380115-8469-4800-a59e-e62bf4b7ca90', '43585190-1383-4972-A05D-28a390fd4d62']) {
    for (const text of [id, `see ${id}, please`]) assert.equal(redactor.redact(text).text, text);
    const digits = id.slice(0, 18);
    // The same digits without the rest of the id are a card, and so are they with something else behind them.
    for (const rest of ['', ' ', '-a59e', `${id.slice(18)}-1`]) {
      assert.equal(redactor.redact(digits + rest).text, `[removed: card_number]${rest}`);
    }
  }
});

test('redact.table: a card is found with its date and its code behind it', () => {
  const visa = ['4111', '1111', '1111', '1111'];
  const amex = ['3782', '822463', '10005'];
  for (const card of [visa.join(' '), visa.join('-'), visa.join(''), amex.join(' '), amex.join('')])
    for (const rest of [' 12/29 123', ' 123', ' 12 29', '-1229'])
      assert.equal(redactor.redact(`${card}${rest}`).text, `[removed: card_number]${rest}`, rest);
  // A number of another kind keeps its digits.
  const order = 'order 4711 1234 5678 9012 12/29';
  assert.equal(redactor.redact(order).text, order);
});

test('redact.table: thirteen digits are a card only beside a word for one', () => {
  // The form of a barcode that begins with the 4 of Germany, whose digits add up as those of a card would.
  const thirteen = ['4222', '2222', '2222', '2'].join('');
  for (const text of [
    `${thirteen} 12 pieces`,
    `Barcode ${thirteen}`,
    `${thirteen}`,
    `EAN ${thirteen}, 3 left`,
  ])
    assert.equal(redactor.redact(text).text, text);
  for (const word of ['Visa', 'card', 'Kartennummer', 'Kreditkarte:', 'my credit card is'])
    assert.equal(redactor.redact(`${word} ${thirteen} 12/29`).text, `${word} [removed: card_number] 12/29`);
  assert.equal(redactor.redact(`${thirteen} is my card`).text, '[removed: card_number] is my card');
});

test('redact.table: the groups of a card may stand apart by a hard space or a dot', () => {
  const visa = ['4111', '1111', '1111', '1111'];
  const amex = ['3782', '822463', '10005'];
  for (const card of [visa, amex])
    for (const between of ['\u00a0', '\u202f', '\u2007', '.'])
      for (const rest of ['', ' 12/29 123', '.', ', thanks'])
        assert.equal(
          redactor.redact(`${card.join(between)}${rest}`).text,
          `[removed: card_number]${rest}`,
          JSON.stringify(between + rest),
        );
  // A number with a point, whose digits would pass.
  const figure = `${visa.join('').slice(0, 1)}.${visa.join('').slice(1)}`;
  assert.equal(redactor.redact(`about ${figure} m`).text, `about ${figure} m`);
});

test('redact.table: field names in every spelling, lists and numbers', () => {
  const { value } = redactor.redactJson({
    headers: { 'x-api-key': LETTERS, 'Proxy-Authorization': LETTERS, Cookie: `sid=${LETTERS}` },
    ...{ botToken: LETTERS, slack_token: LETTERS, 'client-secret': LETTERS, dbPassword: LETTERS },
    ...{ refreshToken: ['one', 'two'], password: 12345678, otp: 493027 },
    kept: {
      ...{ nextPageToken: LETTERS, sync_token: LETTERS, maxTokens: 500, contextTokens: 9, pass: 3 },
      ...{ designToken: 'blue', key: 'name', approvalKey: 'a', code: 'not_found', primaryKey: LETTERS },
    },
  });
  const out = JSON.stringify(value);
  const { kept, ...gone } = value as Record<string, Json>;
  assert.ok(!JSON.stringify(gone).includes(LETTERS), out);
  assert.deepEqual(
    [gone['refreshToken'], gone['password'], gone['otp']],
    [['[removed: token]', '[removed: token]'], '[removed: password]', '[removed: one_time_code]'],
  );
  assert.deepEqual(kept, {
    ...{ nextPageToken: LETTERS, sync_token: LETTERS, maxTokens: 500, contextTokens: 9, pass: 3 },
    ...{ designToken: 'blue', key: 'name', approvalKey: 'a', code: 'not_found', primaryKey: LETTERS },
  });
  assert.deepEqual(redactor.redactJson(value).hits, []);
});

test('redact.table: a secret that JSON names is removed whatever it looks like', () => {
  const { value, hits } = redactor.redactJson({
    ...{ password: 'horse', nested: [{ apiKey: 'x', refresh_token: 'abc', otp: '1' }] },
    ...{
      card: 4_111_111_111_111_111,
      count: 1_700_000_000_000,
      empty: '',
      none: null,
      passwordHint: 'a pet',
    },
  });
  assert.deepEqual(value, {
    ...{
      password: '[removed: password]',
      nested: [
        { apiKey: '[removed: api_key]', refresh_token: '[removed: token]', otp: '[removed: one_time_code]' },
      ],
    },
    ...{ card: '[removed: card_number]', count: 1_700_000_000_000, empty: '', none: null },
    passwordHint: 'a pet',
  });
  assert.equal(
    hits.reduce((n, h) => n + h.count, 0),
    5,
  );
  assert.deepEqual(redactor.redactJson(value).hits, []);
});

test('redact.table: ordinary text is left alone', () => {
  const hash = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
  for (const text of [
    'Order number 4938 2210 7716 has shipped',
    'order #1234567890123456 is on its way',
    `commit ${hash.slice(0, 40)}`,
    `sha256:${hash}`,
    'Call +44 20 7946 0958 or (415) 555-0132 tomorrow',
    'It costs $4,199.00, not €1299,50 or £12000',
    'The code review is on 2026-12-23 at 14:30',
    'area code 4155 and zip code 94107',
    'error code 50001, exit code 1234',
    'promo code 2024 gives 20% off',
    'the token economy: a history',
    'Password reset is on the settings page',
    'Reset your password: [reset link hidden]',
    'Your token: [sign-in link hidden]',
    'my password is weak',
    'The secret: patience',
    'thr_01JABCDEFGHJKMNPQRSTVWXYZ0 and msg_01JABCDEFGHJKMNPQRSTVWXYZ1',
    '550e8400-e29b-41d4-a716-446655440000',
    'https://example.com/search?q=hello&page=2',
    'https://example.com/post?code=welcome-everyone',
    'IBAN DE89 3704 0044 0532 0130 00',
    'Flight BA2490 leaves at 0815 from gate 42',
    'We grew from 120000 to 450000 users in 2025',
    'ssh://git@example.com:2222/repo',
    'Basic responsibilities and basic internationalization of the app',
    'Authorization: required for every user',
    'The authorization is still pending',
    'cookie: chocolate chip, two please',
    'token bucket algorithm, and the bearer of this letter',
    'api key: ask the administrator',
    'The secret: responsibilities',
    'docker run -u 1000:1000 image',
    'curl -u 1000:1000 is odd',
    'pass --token to the command, or --password if it asks',
    'https://example.com/in?token=welcome-everyone',
    'https://example.com/search?key=value&auth=none',
    'let token = nextPageToken; if (token === undefined) return',
    'const apiKey = config.apiKey; token = required',
    'https://user@example.com/path',
    'nextPageToken: "' + LETTERS + '"',
  ]) {
    assert.deepEqual(redactor.redact(text), { text, hits: [], edits: [] });
  }
});

test('redact.table: a range still covers the same words, and one inside a secret covers the note', () => {
  const secret = fake('sk-ant-', 40);
  const text = `first ${secret} middle ${secret} last`;
  const { text: out, edits } = redactor.redact(text);
  const cut = (start: number, end: number): string =>
    out.slice(moveOffset(start, edits, 'start'), moveOffset(end, edits, 'end'));
  for (const word of ['first', 'middle', 'last']) {
    const at = text.indexOf(word);
    assert.equal(cut(at, at + word.length), word);
  }
  const at = text.indexOf(secret);
  assert.equal(cut(at, at + secret.length), '[removed: api_key]');
  assert.equal(cut(at + 3, at + 9), '[removed: api_key]');
  assert.equal(cut(0, text.length), out);
});

test('redact.table: long text and text made to be slow take no time', () => {
  const began = process.hrtime.bigint();
  for (const text of [
    'a'.repeat(100_000),
    'code '.repeat(20_000),
    '1 '.repeat(50_000),
    'password: '.repeat(10_000),
    '-----BEGIN PRIVATE KEY-----'.repeat(3_500),
    'a_'.repeat(50_000),
    'x://'.repeat(25_000),
    `eyJ${'a'.repeat(99_000)}`,
    'token='.repeat(16_000),
    '&key='.repeat(20_000),
    'curl '.repeat(20_000),
    'Authorization: '.repeat(6_000),
    'x-api-'.repeat(16_000),
    'cookie: '.repeat(12_000),
    '--token '.repeat(12_000),
    '<password>'.repeat(10_000),
    `https://${'a'.repeat(99_000)}`,
    'a.token'.repeat(14_000),
    'a-b.'.repeat(25_000),
    '\\"'.repeat(50_000),
  ]) {
    const start = process.hrtime.bigint();
    redactor.redact(text);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < 1000, `${text.slice(0, 12)}: ${ms} ms`);
  }
  assert.ok(Number(process.hrtime.bigint() - began) / 1e6 < 4000);
});

test('redact.table: a number is a sign-in code only where words of signing in, or the form of such a message, say so', () => {
  for (const [text, secret] of CODES) {
    for (const around of [text, `Hi. ${text}`, `(${text})\nthanks`]) {
      const { text: out, hits } = redactor.redact(around);
      assert.ok(!out.includes(secret), around);
      assert.deepEqual([...new Set(hits.map((h) => h.kind))], ['one_time_code'], around);
    }
  }
  for (const text of NO_CODES) {
    for (const around of [text, `Hi. ${text}`, `(${text})\nthanks`]) {
      assert.deepEqual(redactor.redact(around), { text: around, hits: [], edits: [] });
    }
  }
});

test('redact.stable: cleaning what is clean changes nothing, and an offset stays with its words', () => {
  const seed = 291;
  const random = randomFrom(seed);
  const pick = <T>(list: readonly T[]): T => list[random(list.length)] as T;
  const parts = [
    ...SECRETS.map((s) => s.text),
    ...SECRETS.map((s) => s.secret),
    ...PLACES.map(([, place]) => placed(place, pick([LETTERS, fake('', 23, 5)]))),
    ...CODES.map(([text]) => text),
    ...NO_CODES,
    ...[
      '[removed: token]',
      '[removed: ',
      ']',
      '"',
      "'",
      ' ',
      '\n',
      ' and ',
      ', ',
      ': ',
      '=',
      '&',
      '4821',
      'code',
    ],
    ...[
      'password',
      'token=',
      'Bearer ',
      'x',
      'á',
      '👩‍🚀',
      '-',
      '\\"',
      'https://',
      '@',
      '5678',
      '730 418',
      'is',
    ],
  ];
  const names = [
    'text',
    'botToken',
    'password',
    'otp',
    'note',
    'apiKey',
    'nextPageToken',
    ...parts.slice(0, 30),
  ];
  for (let i = 0; i < 3000; i++) {
    const words = Array.from({ length: 1 + random(6) }, () => pick(parts)).join(pick(['', ' ', '\n', ', ']));
    const { text: out, edits } = redactor.redact(words);
    const say = `seed ${seed}, round ${i}`;
    assert.deepEqual(redactor.redact(out), { text: out, hits: [], edits: [] }, say);
    // The map is one of the text that came in: put together from it, the parts that stay give the text that goes out.
    let at = 0;
    for (const e of [...edits, { start: words.length, end: words.length, length: 0 }]) {
      assert.ok(e.start >= at, say);
      const [from, to] = [moveOffset(at, edits, 'end'), moveOffset(e.start, edits, 'start')];
      if (e.start > at) assert.equal(out.slice(from, to), words.slice(at, e.start), say);
      at = e.end;
    }
    const value = {
      [pick(names)]: words,
      [pick(names)]: [words, { [pick(names)]: pick(parts), n: pick([4821, 4_111_111_111_111_111, 7]) }],
    } as JsonObject;
    const once = redactor.redactJson(value).value;
    assert.deepEqual(redactor.redactJson(once), { value: once, hits: [] }, say);
  }
});

test('redact.stable: text whose secrets come to light one after another is done in time', () => {
  for (const text of [
    `login code ${'4821 '.repeat(20_000)}`,
    `login code ${'4821 x '.repeat(14_000)}`,
    'login code 4821 and 5678 '.repeat(4_000),
    '[removed: token]'.repeat(6_000),
    `${'4111111111111111'}x`.repeat(5_800),
  ]) {
    const start = process.hrtime.bigint();
    const { text: out } = redactor.redact(text);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < 1500, `${text.slice(0, 20)}: ${ms} ms`);
    assert.equal(redactor.redact(out).text, out);
  }
});
