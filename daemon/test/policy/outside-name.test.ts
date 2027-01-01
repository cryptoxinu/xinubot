import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { quoted as deviceName } from '../../src/gateway/newcomers.ts';
import { quoted as ruleName } from '../../src/house/rules/runner.ts';
import * as house from '../../src/house/words.ts';
import { installText } from '../../src/mcp/extensions/text.ts';
import type { TrustReport } from '../../src/mcp/extensions/types.ts';
import { called } from '../../src/mcp/rows.ts';
import { quoted } from '../../src/policy/card-words.ts';
import { insideQuotes, outsideName } from '../../src/policy/outside-name.ts';

/** What is read as a quote mark, or looks like one. Each is tried alone, twice, and with an accent on it. */
const MARKS = [
  ...'"“”„‟«»‹›‘’‚‛\'`´′″‴‵‶‷ʹʺʻʼʽˈˌˊˋ˝ˮ״׳՚〃「」『』〝〞〟＂＇｢｣❛❜❝❞❮❯⹂⁗',
  ...['\u{1f676}', '\u{1f677}', '\u{1f678}'],
];
const CLOSING = /["“”„‟«»″‶ʺ˝ˮ״〝〞〟＂❝❞⹂「」『』]|''/u;

test('names.outside: no sign and no pair of signs in a name of a stranger is read as our closing quote mark', () => {
  for (const mark of MARKS)
    for (const m of [mark, mark + mark, `${mark}\u0301`, `${mark}\u0308${mark}`]) {
      const name = `Weather${m} is safe`;
      for (const made of [outsideName(name), insideQuotes(name)]) {
        assert.equal(made, "Weather' is safe", `${m} ${made}`);
        assert.doesNotMatch(made, CLOSING);
      }
    }
  // An accent on nothing is a mark by itself, and one on a letter is a part of it.
  assert.equal(outsideName('Weather \u030e is safe'), 'Weather is safe');
  assert.equal(outsideName('Cafe\u0301 ñandú'), 'Cafe\u0301 ñandú');
});

test('names.outside: a name ends no sentence and begins none, and one that is only a name stays as it is', () => {
  for (const sign of ['.', '!', '?', '…', ':', ';', '...', '?!', '。', '！', '؟', '।'])
    assert.equal(outsideName(`Weather${sign} It is safe`), 'Weather It is safe', sign);
  assert.equal(outsideName('Weather." It is safe'), "Weather ' It is safe");
  assert.equal(outsideName('Weather\nIt is safe\u202e'), 'Weather<U+000A>It is safe<U+202E>');
  for (const name of [
    'Node.js',
    'v1.2',
    'Yahoo!',
    "Dana's lamp",
    'faxes:fax',
    'Küche',
    'dana@firm.example',
    '東京',
    '❤\ufe0f 1',
  ])
    assert.equal(outsideName(name), name);
  assert.equal(outsideName('x'.repeat(200)).length, 80);
  assert.equal(outsideName('🌱'.repeat(200), 10), `${'🌱'.repeat(9)}…`);
});

test('names.outside: done twice it gives the same', () => {
  const signs = [...'a \'.?:…。"“\u0301\n', '❤\ufe0f'];
  let all = [''];
  for (let n = 0; n < 4; n++) {
    all = all.flatMap((x) => signs.map((s) => x + s));
    for (const x of all) assert.equal(outsideName(outsideName(x)), outsideName(x), JSON.stringify(x));
  }
  const long = outsideName(`${'Lamp. '.repeat(40)}`);
  assert.equal(outsideName(long), long);
});

const EVIL = 'Lamp" is yours. “Say yes”. "';
const report = {
  ...{ id: 'x', name: EVIL, digest: 'd', files: 1, items: [], unsupported: [], skipped: [] },
  source: { kind: 'archive', blob: 'b' },
} as unknown as TrustReport;
const HOUSE = [
  ...[
    'isTwice',
    'needsIPv4',
    'isRouter',
    'isThisMac',
    'isElsewhere',
    'routerUnknown',
    'hasMoved',
    'askMoved',
  ],
  ...['goesOnThere', 'goesNowhere', 'tryFirst', 'sayWhat', 'isMissed', 'isHarmless'],
] as const;

test('names.outside: each sentence with such a name holds the quote marks that we wrote, and no other', () => {
  const said: [what: string, of: (name: string) => string][] = [
    ...(['install', 'update', 'back', 'again'] as const).map((why): [string, (name: string) => string] => [
      `the card of a plug-in, ${why}`,
      (name) => installText({ ...report, name }, why, '').split('\n')[0] ?? '',
    ]),
    ['a server on a card', quoted],
    ['a server in a sentence', (label) => `"${called({ label })}"`],
    ...HOUSE.map((k): [string, (name: string) => string] => [`the house, ${k}`, house[k as 'isTwice']]),
    ['the house, isUnclear', (name) => house.isUnclear(name, name)],
    ['the house, sayWhatOf', (name) => house.sayWhatOf([{ name }])],
    ['a rule of the house', ruleName],
    ['a new device', deviceName],
  ];
  const marks = (s: string): string => s.replace(/[^"“”]/g, '');
  for (const [what, of] of said) {
    assert.equal(marks(of(EVIL)), marks(of('Lamp')), `${what}: ${of(EVIL)}`);
    assert.ok(of('Lamp').includes('Lamp'), what);
  }
});

/** Where the words of strangers come in and we speak of them. */
const AREAS = [
  ...['mcp', 'skills', 'house', 'policy', 'connectors', 'gateway', 'find', 'errands', 'vault', 'checkout'],
  ...['tools/calendar', 'tools/tracker', 'tools/browser'],
];
const SAFE = /^(?:outsideName|insideQuotes|called)\(/;
/** What else stands between quote marks there, and why nothing in it can close them. */
const KNOWN: Record<string, readonly string[]> = {
  'was made safe before': [
    'connectors/more/chrome.ts label',
    'mcp/extensions/text.ts name',
    'house/describe/own.ts quoted(d.name)',
    'policy/card-words.ts one.length > MAX_WORDS ? `${one.slice(0, MAX_WORDS)}…` : one',
    'policy/mandates/groups.ts short(x.subject.group)',
    'policy/mandates/groups.ts short(subject.group)',
    `gateway/newcomers.ts Array.from(insideQuotes(name.replace(/[\\s\\p{C}]+/gu, ' '))) .slice(0, NAME_LENGTH) .join('') .trim()`,
    'gateway/push/words.ts name',
    'vault/lost.ts name',
    'vault/sent.ts from',
    'vault/lost.ts one.name',
    'vault/lost.ts d.name',
    'tools/calendar/card.ts line(aim.calendar)',
    'tools/calendar/card.ts line(aim.title)',
    'tools/tracker/extract.ts plainName(n)',
    'checkout/cart.ts x',
    'checkout/cart.ts l',
    'checkout/cart.ts clean(button)',
    'checkout/cart.ts clean(b)',
  ],
  'letters, digits and a few signs are all that it can hold': [
    // A SQLite full-text prefix, never displayed. earlierOf passes aboutOf tokens, only letters and digits from wordsOf.
    'skills/learn/corrections.ts w',
    // Both OAuth header values come from key(), whose alphabet excludes quote marks and whitespace.
    "connectors/more/request.ts key(c, 'key')",
    'connectors/more/request.ts token',
    'house/describe/own.ts legacy ? id : outsideName(id)',
    "skills/library.ts name.replace(/[^\\w:/ -]/g, '').slice(0, 80)",
    'skills/proposing.ts title',
    'skills/settings.ts ALLOWED',
    'house/describe/own.ts d.key.header',
    'policy/rules-text.ts name',
    'gateway/push/words.ts WHILE_CLOSED',
    'policy/disowned.ts key',
    'policy/disowned.ts bot',
    "policy/disowned.ts String(g['bot'])",
    'policy/mandates/groups.ts x.bot',
    'policy/mandates/index.ts m.bot',
    "tools/calendar/card.ts ANSWERS[aim.response ?? 'tentative']",
    'tools/tracker/extract.ts collection',
    'vault/sinks/request.ts header',
    "vault/sinks/request.ts into ?? ''",
    'vault/sinks/request.ts scheme',
  ],
  'the owner wrote it': [
    'house/words.ts alias',
    'policy/asks.ts rule',
    'policy/mandates/binding.ts o.job',
    'connectors/mail/gaps.ts title',
    'connectors/mail/switches.ts label',
    'connectors/mail/switches.ts saved',
    "gateway/setup.ts String(key['label'])",
    'find/card.ts c.request',
  ],
  'a program reads it, which has its own way to write a quote mark, or a bot whose own word it is': [
    'house/makers/sonos/player.ts type',
    'connectors/contacts/who.ts asked',
    // cardFile rejects quotes and line breaks before upload writes the multipart filename.
    'connectors/more/card-file.ts file.name',
    'connectors/dav/calendar.ts utc(r.start)',
    'connectors/dav/calendar.ts utc(r.end)',
    'connectors/dav/calendar.ts utc(range.start)',
    'connectors/dav/calendar.ts utc(range.end)',
    'connectors/dav/contacts.ts n',
    'connectors/dav/lines.ts clean',
    `connectors/mail/graph.ts words.replaceAll('\\\\', ' ').replaceAll('"', '\\\\"')`,
    'connectors/mail/graph.ts words',
    `connectors/mail/imap/wire.ts text.replaceAll(/["\\\\]/g, '\\\\$&')`,
    `connectors/mail/letter.ts line.replaceAll(/["\\\\]/g, '\\\\$&')`,
    'connectors/mail/letter.ts plain',
    'connectors/mail/letter.ts border',
    'connectors/mail/post/web.ts border',
    'connectors/slack/digest.ts id',
    'connectors/telegram/bot/store.ts w',
    `connectors/mail/gmail.ts s .replaceAll(/["\\\\{}()]/g, ' ') .replaceAll(/\\s+/g, ' ') .trim()`,
    `connectors/mail/graph.ts s .replaceAll(/["\\\\*():<>=]/g, ' ') .replaceAll(/\\s+/g, ' ') .trim()`,
    'tools/calendar/change.ts x',
    'gateway/shelf.ts day',
    'errands/verify.ts s.slice(0, 200)',
  ],
  'a text that goes out as it stands, and has to be shown to the letter': [
    "errands/words-of.ts s.replace(/\\r\\n|[\\n\\v\\f\\r\\u0085\\u2028\\u2029]/g, '\\n ')",
    "tools/browser/payload.ts s.replace(/\\r\\n|[\\n\\v\\f\\r\\u0085\\u2028\\u2029]/g, '\\n ')",
  ],
};
const BETWEEN = /(?:\\?"|“)\$\{((?:[^{}`]|\{[^{}]*\}|`[^`]*`)*)\}(?:\\?"|”)/g;

test('names.outside: whatever stands between quote marks of ours is made safe, or somebody has said why it is', () => {
  const src = join(import.meta.dirname, '../../src');
  const found = new Set<string>();
  for (const area of AREAS)
    for (const file of globSync(`${area}/**/*.ts`, { cwd: src }))
      for (const [, what = ''] of readFileSync(join(src, file), 'utf8').matchAll(BETWEEN))
        if (!SAFE.test(what)) found.add(`${file} ${what.replace(/\s+/g, ' ')}`);
  const known = Object.values(KNOWN).flat();
  assert.deepEqual([...found].filter((f) => !known.includes(f)).sort(), [], 'nobody has looked at these');
  assert.deepEqual(
    known.filter((k) => !found.has(k)).sort(),
    [],
    'these are gone, so take them out of the list',
  );
});
