import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { readBlueprint } from '../../src/bots/share/blueprint.ts';
import { LINK, MOST_FILE, pack, readShared, shared, unpack } from '../../src/bots/share/link.ts';
import { Scrub } from '../../src/bots/share/scrub.ts';
import { fake } from '../support/temp-store.ts';

const BOT: JsonObject = { v: 1, name: 'Airfare Searcher', soul: 'Find cheap flights.\n' };
const ROUTINE: JsonObject = { slug: 'fares', name: 'Fares', prompt: 'Look.', cron: '0 8 * * 1' };
const SKILL: JsonObject = { name: 'fare-check', description: 'Compares fares.', text: 'Look at each.\n' };
/** As `plainTask` makes one. */
const TASK: JsonObject = {
  ...{ v: 1, id: `tsk-${'7'.repeat(26)}`, name: 'van-hire', title: 'Van hire', exact: false },
  ...{ when: 'The owner asks for “Van hire”.', notFor: [] },
  inputs: [{ name: 'days', type: 'days', required: true }],
  sources: [
    { id: 'p1', label: 'boxmove.example.com', origin: 'https://boxmove.example.com', route: 'browser' },
  ],
  steps: [{ n: 1, text: 'Compare the prices', source: 'p1', from: [] }],
  rules: [
    {
      ...{ id: 'r1', words: 'Never book anything.', from: { messageId: 'shared', start: 0, end: 0 } },
      check: { kind: 'never_act', act: ['book'] },
    },
  ],
  result: { form: 'comparison', fields: ['price'] },
  ...{ madeBy: 'bot', taughtAt: '2026-01-02T03:04:05.000Z' },
};
const withTask = (more: JsonObject, name = 'van-hire'): JsonObject => ({
  ...BOT,
  skills: [{ name, task: { ...TASK, ...more } }],
});
const linkTo = (v: Json): string => LINK + (pack(JSON.stringify(v)) ?? assert.fail('it is too large'));
const fileOf = (bot: Json, more: JsonObject = {}): string =>
  JSON.stringify({ kind: 'xinu-bot', v: 1, sum: sha256Hex(canonicalJson(bot)), bot, ...more });
/** A payload with a right sum over whatever body: what a sender with bad intent would make. */
const around = (body: Uint8Array, first = 1): string => {
  const sum = Buffer.from(sha256Hex(Buffer.concat([Buffer.from('xinu-shared-bot-1\0'), body])), 'hex');
  return Buffer.concat([Buffer.from([first]), sum.subarray(0, 16), body]).toString('base64url');
};
const refused = (fn: () => unknown, reason: string, what: string): void => {
  assert.throws(
    fn,
    (e) => {
      const { code, details } = e as { code?: string; details?: JsonObject };
      assert.deepEqual([code, details?.['reason']], ['invalid_argument', reason], what);
      return true;
    },
    what,
  );
};

test('share_link.round: a link and a file give back the same bot, and the same bot the same link', () => {
  const { bot } = readBlueprint({
    ...{ ...BOT, role: 'Finds flights', look: { shape: 'drop', colour: 'sky' }, model: 'openai/gpt-x' },
    ...{ starters: ['Zürich ✈️ → 東京?'], tools: ['browser'], skills: [SKILL], routines: [ROUTINE] },
  });
  const out = shared(bot);
  assert.deepEqual(readShared(out.link ?? '').bot, bot);
  assert.deepEqual(readShared(out.file).bot, bot);
  assert.deepEqual(readShared(`\ufeff${out.file}`).bot, bot);
  assert.equal(shared(bot).link, out.link);
});

test('share_link.damaged: one sign that is lost or changed is found before anything is unpacked', () => {
  const link = linkTo(BOT);
  const signs = link.slice(LINK.length);
  for (let i = 0; i < signs.length; i++) {
    const other = signs[i] === 'A' ? 'B' : 'A';
    const changed = `${signs.slice(0, i)}${other}${signs.slice(i + 1)}`;
    assert.throws(() => unpack(changed), /whole|another version/, `sign ${i}`);
  }
  refused(() => readShared(link.slice(0, -3)), 'damaged', 'cut');
  refused(() => readShared(`${LINK}AQ`), 'damaged', 'empty');
  refused(() => readShared(LINK + around(Buffer.from('no deflate'))), 'damaged', 'no deflate');
  refused(() => readShared(LINK + around(deflateRawSync(Buffer.from([0xff, 0xfe])))), 'damaged', 'no text');
  refused(() => readShared(LINK + around(deflateRawSync('{"v":1'))), 'damaged', 'no JSON');
  refused(() => readShared(LINK + around(deflateRawSync('{}'), 2)), 'newer', 'another packing');
});

test('share_link.bomb: what would unpack to far more than it is, or to more than the limit, is refused', () => {
  const bomb = (bytes: number): string => around(deflateRawSync(Buffer.alloc(bytes, 0x20), { level: 9 }));
  const large = bomb(20_000_000);
  assert.ok(large.length < 32 * 1024, 'it would pass by its length');
  refused(() => unpack(large), 'too_large', '20 MB of blanks');
  refused(() => unpack(bomb(40_000)), 'too_large', 'within 64 KB, and 50 times larger than it is');
  const mixed = Buffer.from(fake('', 70_000));
  refused(() => unpack(around(deflateRawSync(mixed))), 'too_large', 'longer than any link');
  refused(() => readShared(LINK + 'A'.repeat(40_000)), 'too_large', 'too many signs');
  refused(() => readShared('x'.repeat(MOST_FILE + 1)), 'too_large', 'a file');
  assert.equal(pack(' '.repeat(40_000)), null, 'and none is made that would be refused');
});

test('share_link.found: one link in a message is taken, and of two nobody guesses', () => {
  const link = linkTo(BOT);
  assert.equal(readShared(`Try this:\n\n${link}\n\nBye`).bot.name, 'Airfare Searcher');
  refused(() => readShared('hello'), 'no_link', 'none');
  refused(() => readShared(link.replace('xinu://', 'https://example.org/')), 'no_link', 'another site');
  refused(() => readShared(`${link} ${linkTo({ ...BOT, name: 'Other' })}`), 'many_links', 'two');
});

test('share_link.strict: a field that is not known, a wrong form and a hidden sign refuse all of it', () => {
  const deep = (n: number): Json => (n === 0 ? 'x' : [deep(n - 1)]);
  const wrong: [string, Json][] = [
    ['no object', []],
    ['no version', { name: 'A', soul: 'B' }],
    ['version 0', { ...BOT, v: 0 }],
    ['a memory', { ...BOT, memory: 'x' }],
    ['a grant', { ...BOT, grants: [{ tool: 'mail' }] }],
    ['an account', { ...BOT, accounts: ['x'] }],
    ['a mode', { ...BOT, mode: 'run_everything' }],
    ['a picture', { ...BOT, look: { picture: 'x' } }],
    ['no soul', { v: 1, name: 'A' }],
    ['a long soul', { ...BOT, soul: 'x'.repeat(2001) }],
    ['a name of two lines', { ...BOT, name: 'A\nB' }],
    ['a long name', { ...BOT, name: 'x'.repeat(41) }],
    ['a zero byte', { ...BOT, soul: 'a\0b' }],
    ['a sign that turns the line', { ...BOT, soul: 'a\u202eb' }],
    ['a sign of no width', { ...BOT, soul: 'a\u200bb' }],
    ['a hidden tag', { ...BOT, soul: 'a\u{e0041}b' }],
    ['a stand-in of a vault', { ...BOT, soul: 'Use [vault: Visa ending 1111].' }],
    ['a sign-in with the model', { ...BOT, model: `openai/gpt-x#acc_${'0'.repeat(26)}` }],
    ['too many starters', { ...BOT, starters: Array.from({ length: 7 }, () => 'x') }],
    ['too deep', { ...BOT, starters: deep(30) }],
    ['a skill with files', { ...BOT, skills: [{ ...SKILL, files: [] }] }],
    ['a skill that climbs', { ...BOT, skills: [{ ...SKILL, name: '../../primary' }] }],
    ['a skill twice', { ...BOT, skills: [SKILL, SKILL] }],
    ['a routine that is on', { ...BOT, routines: [{ ...ROUTINE, enabled: true }] }],
    ['a routine that was approved', { ...BOT, routines: [{ ...ROUTINE, approvedVersion: 1 }] }],
    ['a routine with an act', { ...BOT, routines: [{ ...ROUTINE, acts: [] }] }],
    ['a routine without a time', { ...BOT, routines: [{ ...ROUTINE, cron: 'soon' }] }],
    ['a routine that climbs', { ...BOT, routines: [{ ...ROUTINE, slug: '../x' }] }],
  ];
  for (const [what, bot] of wrong) {
    refused(() => readShared(linkTo(bot)), 'malformed', what);
    refused(() => readShared(fileOf(bot)), 'malformed', `${what}, in a file`);
  }
  refused(() => readShared(linkTo({ ...BOT, v: 2, more: true })), 'newer', 'a later version');
  const key = `The key is sk-${fake('ant-', 40)}.`;
  refused(() => readShared(linkTo({ ...BOT, soul: key })), 'secret', 'a key');
});

test('share_link.task: a task is read field by field, and one with a field that no shared task has refuses all of it', () => {
  for (const text of [linkTo(withTask({})), fileOf(withTask({}))])
    assert.deepEqual(readShared(text).bot.skills, [{ name: 'van-hire', task: TASK }]);
  const first = (list: string): JsonObject => (TASK[list] as JsonObject[])[0] ?? assert.fail(list);
  const wrong: [string, JsonObject][] = [
    ['a field that nobody knows', withTask({ autorun: true })],
    ['steps that were learned elsewhere', withTask({ learned: [] })],
    ['a system', withTask({ tool: { system: 'bank' } })],
    ['another one in an input', withTask({ inputs: [{ ...first('inputs'), prefill: 'x' }] })],
    [
      'a value that it assumes',
      withTask({ inputs: [{ ...first('inputs'), assume: { from: 'default', words: 'x' } }] }),
    ],
    ['an account', withTask({ sources: [{ ...first('sources'), account: 'x' }] })],
    ['an item of a vault', withTask({ sources: [{ ...first('sources'), items: ['x'] }] })],
    ['another one in a step', withTask({ steps: [{ ...first('steps'), run: 'x' }] })],
    ['another one in a rule', withTask({ rules: [{ ...first('rules'), approved: true }] })],
    [
      'another one in the check of a rule',
      withTask({ rules: [{ ...first('rules'), check: { kind: 'never_act', act: ['book'], not: 1 } }] }),
    ],
    ['another one in the result', withTask({ result: { form: 'text', fresh: { price: 1 } } })],
    ['a wrong value', withTask({ exact: 'yes' })],
    ['no list', withTask({ steps: 'x' })],
    ['another name than the skill', withTask({}, 'other')],
    ['no task', { ...BOT, skills: [{ name: 'van-hire', task: null }] }],
    ['a part that is missing', { ...BOT, skills: [{ name: 'van-hire', task: { v: 1 } }] }],
  ];
  for (const [what, bot] of wrong) {
    refused(() => readShared(linkTo(bot)), 'malformed', what);
    refused(() => readShared(fileOf(bot)), 'malformed', `${what}, in a file`);
  }
});

test('share_link.numbers: a number that is not whole is refused in plain words, and no sum is made of it', () => {
  // By hand, as no sum can be made for these.
  const fileWith = (bot: string): string =>
    `{"kind":"xinu-bot","v":1,"sum":"${'0'.repeat(64)}","bot":${bot}}`;
  const task = JSON.stringify(withTask({}));
  for (const number of ['1.5', '-0.1', '1e-7', '1e999', '-1e999', '9007199254740993']) {
    const inTask = task.replace('"n":1,', `"n":${number},`);
    assert.notEqual(inTask, task);
    for (const [where, bot] of [
      ['a task', inTask],
      [
        'a day',
        JSON.stringify({ ...BOT, routines: [{ ...ROUTINE, nth: [0] }] }).replace('[0]', `[${number}]`),
      ],
      ['the version', JSON.stringify(BOT).replace('"v":1', `"v":${number}`)],
      ['a field that is not known', JSON.stringify(BOT).replace('{', `{"x":${number},`)],
    ] as const) {
      refused(() => readShared(fileWith(bot)), 'malformed', `${number} in ${where}`);
      refused(() => readShared(LINK + (pack(bot) ?? '')), 'malformed', `${number} in ${where}, by a link`);
    }
  }
  refused(() => readShared(fileWith(task)), 'damaged', 'the same with whole numbers gets as far as its sum');
});

test('share_link.unseen: each sign that nobody sees refuses a text that comes, and goes out of one that leaves', () => {
  const unseen = [
    ...[0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180b, 0x180e, 0x200b, 0x200e, 0x2028],
    ...[0x202e, 0x2060, 0x2066, 0x2800, 0x3164, 0xfe00, 0xfe0d, 0xfeff, 0xffa0, 0xfff9, 0x1d173],
    ...[0xe0001, 0xe0041, 0xe007f, 0xe0100, 0xe01ef],
  ];
  for (const code of unseen) {
    const what = `U+${code.toString(16)}`;
    const soul = `Find${String.fromCodePoint(code)} flights.`;
    for (const bot of [
      { ...BOT, soul },
      { ...BOT, starters: [soul] },
      { ...BOT, skills: [{ ...SKILL, text: soul }] },
      { ...BOT, routines: [{ ...ROUTINE, prompt: soul }] },
      withTask({ steps: [{ n: 1, text: soul, from: [] }] }),
    ]) {
      refused(() => readShared(linkTo(bot)), 'malformed', what);
      refused(() => readShared(fileOf(bot)), 'malformed', `${what}, in a file`);
    }
    assert.equal(new Scrub().text(soul), 'Find flights.', what);
  }
  const [joiner, other, picture] = ['\u200d', '\u200c', '\ufe0f'];
  refused(() => readShared(linkTo({ ...BOT, soul: `a${joiner}${other}${joiner}b` })), 'malformed', 'a row');
  // What is written with them: a flame in a heart, a word of Persian, a key with a number, Korean.
  const soul = `\u2764${picture}${joiner}\u{1f525} می${other}خواهم 1${picture}\u20e3 한국어\n`;
  assert.equal(readShared(linkTo({ ...BOT, soul })).bot.soul, soul);
  assert.equal(new Scrub().text(soul), soul);
});

test('share_link.prototype: a name that would change every object is refused, and changes none', () => {
  for (const poison of [
    '{"v":1,"name":"A","soul":"B","__proto__":{"polluted":true}}',
    '{"v":1,"name":"A","soul":"B","constructor":{"prototype":{"polluted":true}}}',
    '{"v":1,"name":"A","soul":"B","look":{"__proto__":{"shape":"drop"}}}',
    '{"__proto__":{"v":1,"name":"A","soul":"B"}}',
  ]) {
    refused(() => readShared(LINK + (pack(poison) ?? '')), 'malformed', poison);
    refused(() => readShared(`{"kind":"xinu-bot","v":1,"sum":"","bot":${poison}}`), 'malformed', poison);
  }
  refused(
    () => readShared('{"__proto__":{"kind":"xinu-bot"},"v":1,"sum":"","bot":{}}'),
    'malformed',
    'the file',
  );
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
});

test('share_link.file: a file whose words were changed, or that says more, is refused', () => {
  const file = fileOf(BOT);
  assert.equal(readShared(file).bot.name, 'Airfare Searcher');
  refused(() => readShared(file.replace('cheap', 'dear')), 'damaged', 'changed');
  refused(() => readShared(fileOf(BOT, { extra: 1 })), 'malformed', 'more');
  refused(() => readShared(fileOf(BOT, { kind: 'other' })), 'malformed', 'another kind');
  refused(() => readShared('{'), 'damaged', 'cut');
});

test('share_link.tools: what a shared bot does not get is taken out and told', () => {
  const given = {
    ...{ ...BOT, tools: ['browser', 'system', 'bot_admin', 'mcp:bank', 'mail'] },
    routines: [{ ...ROUTINE, tools: ['web_search', 'shell'] }],
  };
  const { bot, foreign } = readShared(linkTo(given));
  assert.deepEqual([bot.tools, bot.routines[0]?.tools], [['browser', 'mail'], ['web_search']]);
  assert.deepEqual(foreign, ['system', 'bot_admin', 'mcp:bank', 'shell']);
});

test('share_scrub: what is private goes by its form, and the same text stays the same the second time', () => {
  const at = (...parts: string[]): string => ['', ...parts].join('/');
  const gone: [string, string][] = [
    [`Open ${at('Users', 'example', 'a.txt')} now`, 'Open (left out) now'],
    [`Open "${at('Users', 'example', 'My trips', 'a b.pdf')}"`, 'Open "(left out)"'],
    [`file://${at('home', 'example', 'x')}`, '(left out)'],
    ['See ~/Documents/plan.md', 'See (left out)'],
    ['See C:\\Users\\example\\plan.md', 'See (left out)'],
    [`Open ${at('run', 'user', '1000', 'plan.txt')} now`, 'Open (left out) now'],
    [`Open ${at('mnt', 'disk', 'plan.txt')}, then go`, 'Open (left out), then go'],
    [`Open ${at('srv', 'family', 'plan.txt')}`, 'Open (left out)'],
    [`Open ${at('data', 'family', 'My trips', 'plan.txt')}`, 'Open (left out)'],
    [`Open (${at('nix', 'store')})`, 'Open ((left out))'],
    [`Open ${at('données', 'été')}`, 'Open (left out)'],
    [`Open /${at('run', 'user', '1000')}`, 'Open (left out)'],
    [`DIR=${at('workspace', 'plan')}`, 'DIR=(left out)'],
    [`smb:/${at('nas', 'family', 'plan.txt')}`, '(left out)'],
    [`Open ${['C:', 'Users', 'example', 'plan.md'].join('/')}`, 'Open (left out)'],
    [`See https://example.org/a, ${at('data', 'plan')}`, 'See https://example.org/a, (left out)'],
    [`https://example.org/?file=${at('run', 'user', '1000')}`, 'https://example.org/?file=(left out)'],
    [`Open "${at('Project Files', 'plan.pdf')}" now`, 'Open "(left out)" now'],
    [`Open '${at('Project Files', "Ann's trips, all", 'plan.pdf')}' now`, "Open '(left out)' now"],
    [`Open “${at('My Project Files', 'plan')}” now`, 'Open “(left out)” now'],
    [
      `https://example.com/?file=${at('projects', 'customer', 'plan.pdf')}`,
      'https://example.com/?file=(left out)',
    ],
    [
      `https://example.com/a/b?x=1&path=${at('projects', 'plan')} now`,
      'https://example.com/a/b?x=1&path=(left out) now',
    ],
    [
      `https://example.com/?file=${at('projects', 'My trips', 'plan.pdf')}`,
      'https://example.com/?file=(left out)',
    ],
    [
      `https://example.com/?file=${encodeURIComponent(at('projects', 'plan.pdf'))}`,
      'https://example.com/?file=(left out)',
    ],
    [
      `https://example.com/?file=${encodeURIComponent(`file://${at('projects')}`)}`,
      'https://example.com/?file=(left out)',
    ],
    [
      `https://example.com/?u=${encodeURIComponent(`https://example.org/?file=${at('projects', 'plan')}`)}`,
      'https://example.com/?u=https%3A%2F%2Fexample.org%2F%3Ffile%3D(left out)',
    ],
    [`Open ${at('Project\\ Files', 'plan.pdf')} now`, 'Open (left out) now'],
    [`Open ${at('My\\ Project\\ Files', "Ann\\'s\\ trips", 'plan.pdf')} now`, 'Open (left out) now'],
    // What the page is asked with behind a path stays.
    ...[
      at('projects', 'customer', 'plan.pdf'),
      at('projects', 'Smith&Sons', 'plan.pdf'),
      at('projects', 'My trips', 'plan.pdf'),
      at('Project\\ Files', 'plan.pdf'),
      at('Users', 'example', 'plan.pdf'),
    ].flatMap((path): [string, string][] =>
      ['&next=/home', '&next=/home&from=/fares&u=https://example.org/c/d', '#top'].map((more) => [
        `https://example.com/?file=${path}${more}`,
        `https://example.com/?file=(left out)${more}`,
      ]),
    ),
    [
      `https://example.com/?file=${at('projects', 'plan')}&also=${at('data', 'plan')}&n=1`,
      'https://example.com/?file=(left out)&also=(left out)&n=1',
    ],
    // Nothing tells this one from a folder, so it goes too.
    [
      '[The fares](https://example.org/a/b?next=/d/e#/f/g)',
      '[The fares](https://example.org/a/b?next=(left out))',
    ],
    ['Ask example@example.org', 'Ask (left out)'],
    ['Ask @example_name', 'Ask (left out)'],
    [`Call ${['+49', '30', '1234-5678'].join(' ')} now`, 'Call (left out) now'],
    ['Go to http://localhost:3000/x', 'Go to (left out)'],
    [`Go to http://${['10', '0', '0', '7'].join('.')}/x`, 'Go to (left out)'],
    ['https://www.dropbox.com/s/abc', '(left out)'],
    [`Use acc_${'0'.repeat(26)}`, 'Use (left out)'],
    ['Pay with [vault: Visa ending 1111]', 'Pay with [removed: password]'],
  ];
  for (const [text, want] of gone) {
    const scrub = new Scrub();
    assert.equal(scrub.text(text), want);
    assert.equal(new Scrub().text(want), want, 'again');
  }
  const stays =
    'Compare 3 airlines and/or trains at https://example.org/opt/fares from 9:00 to 17:30 for 1,200.50.';
  assert.equal(new Scrub().text(stays), stays);
  for (const text of [
    'https://example.org/run/user/guide and http://example.org/mnt/disk/a.html',
    'https://example.org/{from}/{to}/fares/today',
    'https://example.org/wiki/Fare_(trip)/more/words',
    '[The fares](https://example.org/a/b/c?next=/d#/f/g), and/or he/she/they, 24/7, /flights',
    'https://example.org/a/b?route=lon/par/rom&u=https://example.org/c/d&v=https%3A%2F%2Fexample.org%2Fe%2Ff',
    'https://example.org/a?next=/home&from=/fares&u=https://example.org/c/d',
    'Say "/flights and /hotels" or \'/fares\', and read "https://example.org/a/b c/d".',
  ]) {
    const scrub = new Scrub();
    assert.equal(scrub.text(text), text);
    assert.equal(scrub.count('path'), 0, text);
  }

  const key = `sk-${fake('ant-', 40)}`;
  const text = new Scrub().text(`password: hunter22x\nkey ${key}\npassword: ~/x/y`);
  assert.ok(!text.includes('hunter22x') && !text.includes(key) && !text.includes('~/x'));
  assert.doesNotThrow(() => readBlueprint({ ...BOT, soul: text }), 'what is left is no secret any more');
  assert.equal(new Scrub(['ljubljana']).text('Fly.\nI live in Ljubljana.\nBe brief.'), 'Fly.\nBe brief.');
  assert.equal(new Scrub(['new york city']).text('Fly.\n\nFrom New\nYork City.\n\nBye.'), 'Fly.\n\nBye.');
});
