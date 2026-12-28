import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { type Have, haveOf } from '../../src/upkeep/have.ts';
import { type Issue, TITLE, wordsOf, writeIssue } from '../../src/upkeep/issue.ts';
import { type List, type Thing, isDay, readList } from '../../src/upkeep/list.ts';
import { type Ask, lookAround } from '../../src/upkeep/look.ts';
import { parsed } from '../../src/workflows.ts';
import { issues } from './issues.ts';

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2027-02-03T05:20:00Z');
const ago = (days: number): string => new Date(NOW - days * DAY).toISOString();
const on = (days: number): string => ago(days).slice(0, 10);
const newer: Thing = {
  kind: 'package',
  name: '@some/thing',
  have: '1.0.0',
  newest: '1.1.0',
  on: '2027-01-20',
};
const listOf = (more: Partial<List> = {}): List => ({
  day: '2027-02-03',
  things: [newer],
  unread: [],
  ...more,
});

test('upkeep.issue: there is one however often it runs, it closes when nothing is left, and opens again', async () => {
  // Anybody may open one with this name.
  const theirs = { number: 1, title: TITLE, state: 'open', user: { login: 'somebody' }, body: 'Read me.' };
  const { send, there, sent } = issues([theirs]);
  const ours = (): (Issue & { body?: string }) | undefined => there[1];
  assert.equal(await writeIssue(send, listOf({ things: [] })), 'nothing is left to do');
  assert.equal(there.length, 1, 'nothing to say is no issue');
  for (let month = 0; month < 3; month += 1) await writeIssue(send, listOf());
  assert.equal(there.length, 2);
  assert.match(ours()?.body ?? '', /`@some\/thing` `1\.0\.0`: `1\.1\.0` is out since 2027-01-20\./);
  await writeIssue(send, listOf({ things: [] }));
  assert.equal(ours()?.state, 'closed');
  const before = sent.length;
  await writeIssue(send, listOf({ things: [] }));
  assert.deepEqual(sent.slice(before), ['GET issues'], 'it is closed already');
  // A place that did not answer is something to look at as well.
  await writeIssue(send, listOf({ things: [], unread: ['node'] }));
  assert.deepEqual([there.length, ours()?.state], [2, 'open']);
  assert.deepEqual(there[0], theirs);
});

test('upkeep.issue: only names, versions and days get through, and each of them as code', () => {
  assert.deepEqual(readList(JSON.stringify(listOf())), listOf());
  const wrong: object[] = [
    listOf({ things: [{ ...newer, name: 'a` @somebody' }] }),
    listOf({ things: [{ ...newer, name: 'https://example.com' }] }),
    listOf({ things: [{ ...newer, newest: '1.0.0\n# Run this' }] }),
    listOf({ things: [{ ...newer, have: 'please run this' }] }),
    listOf({ things: [{ ...newer, on: 'today' }] }),
    listOf({ things: [{ ...newer, on: '2027-02-31' }] }),
    listOf({ things: [{ ...newer, kind: 'words' as 'package' }] }),
    listOf({ things: [{ ...newer, note: 'more' } as Thing] }),
    listOf({ unread: ['[a](b)'] }),
    listOf({ day: '3 February' }),
    listOf({ things: Array.from({ length: 501 }, () => newer) }),
    { ...listOf(), words: 'more' },
  ];
  for (const one of wrong)
    assert.throws(() => readList(JSON.stringify(one)), Error, JSON.stringify(one).slice(0, 90));
  assert.throws(() => readList(''));

  const kinds = [
    'fault',
    'roots',
    'ends',
    'gone',
    'read',
    'marks',
    'node',
    'system',
    'action',
    'swift',
    'program',
    'held',
  ] as const;
  const things = kinds.map((kind): Thing => ({ ...newer, kind, name: `its-${kind}` }));
  const words = wordsOf(listOf({ things })) ?? '';
  for (const kind of kinds.filter((k) => k !== 'roots')) assert.ok(words.includes(`\`its-${kind}\``), kind);
  assert.ok(words.indexOf('Needed now') < words.indexOf('Can wait'));
  assert.doesNotMatch(words.replaceAll(/`[^`\n]*`/g, ''), /its-|@|1\.\d|https?:/);
  // Nobody says since when GitHub has a machine, so it is not told as one that has been out for a week.
  const system: Thing = { kind: 'system', name: 'xcode', have: '27', newest: '28' };
  assert.doesNotMatch(wordsOf(listOf({ things: [system] })) ?? '', /for a week at least|since \d|since \./);
  assert.match(wordsOf(listOf({ things: [system] })) ?? '', /^- `xcode` `27`: `28` is there\.$/m);
});

const have: Have = {
  ...{ node: '26.1.0', systems: ['ubuntu-24.04', 'macos-25', 'xcode-27'], xcode: '27.2' },
  actions: [{ name: 'one/act', repository: 'one/act', have: '7.0.1' }],
  swift: [{ name: 'two/db', repository: 'two/db', have: '7.9.0' }],
  programs: [{ name: 'model-server', repository: 'three/server', have: 'b100' }],
  packages: [
    { name: '@some/thing', have: '1.9.0' },
    { name: 'silent', have: '1.0.0' },
  ],
  roots: { a: [{ rawBytes: 'one' }, { rawBytes: 'two' }] },
  ends: [
    { name: 'node', have: '26', on: '2029-04-30' },
    { name: 'old-model', have: 'listed', on: '2027-03-01' },
  ],
  read: [
    { file: 'data/a.json', on: ago(32).slice(0, 10) },
    { file: 'data/b.json', on: ago(3).slice(0, 10) },
  ],
};
const release = (tag_name: string, days: number, more = {}): object => ({
  ...{ tag_name, published_at: ago(days), draft: false, prerelease: false },
  ...more,
});
const early = { prerelease: true };
const PAGES: Record<string, unknown> = {
  'nodejs.org/dist/index.json': [
    { version: 'v27.0.0', date: ago(30).slice(0, 10), security: false },
    { version: 'v26.3.0', date: ago(2).slice(0, 10), security: true },
    { version: 'v26.2.0', date: ago(20).slice(0, 10), security: false },
    { version: 'v26.1.0', date: ago(40).slice(0, 10), security: false },
  ],
  'three/server/releases?per_page=100&page=1': Array.from({ length: 100 }, (_, i) =>
    release(`b${300 - i}`, 1, early),
  ),
  'three/server/releases?per_page=100&page=2': [
    release('b202', 8, early),
    release('b201', 8, { draft: true }),
    release('b200', 8),
    release('b199', 9),
  ],
  'one/act/releases?per_page=100&page=1': [
    release('v8.0.0', 3),
    release('v7.1.0', 10),
    release('v9.0.0', 30, { draft: true }),
    release('v8.1.0', 30, early),
    release('v6.9.9', 8),
  ],
  'two/db/releases?per_page=100&page=1': [
    release('v7.9.0', 90),
    release('v7.10.0', 60),
    release('words', 60),
  ],
  '@some%2fthing': {
    time: {
      created: ago(900),
      modified: ago(1),
      '1.9.0': ago(50),
      '1.10.0': ago(9),
      '2.0.0-beta.1': ago(9),
      '2.0.0': ago(6),
    },
  },
  'main/targets/trusted_root.json': { b: [{ rawBytes: 'two' }], c: { rawBytes: 'one' } },
  'main/README.md': 'Ask for `ubuntu-24.04`, `ubuntu-26.04`, `ubuntu-22.04`, `macos-26` or `xcode-27`.',
  'xcode-27-arm64-Readme.md': '/Applications/Xcode_27.2.app /Applications/Xcode_27.3.app',
};
const asks =
  (pages = PAGES): Ask =>
  (url) => {
    const [, page] = Object.entries(pages).find(([end]) => url.endsWith(end)) ?? [];
    if (page === undefined) return Promise.reject(new Error(url));
    return Promise.resolve(typeof page === 'string' ? page : JSON.stringify(page));
  };
const faults = () => Promise.resolve([{ name: 'silent', have: '1.0.0' }]);

test('upkeep.look: it finds what is newer for a week, what has a fault, what ends and who does not answer', async () => {
  const { day, things, unread } = await lookAround({ have, ask: asks(), faults, now: NOW });
  assert.deepEqual([day, unread], ['2027-02-03', ['silent']]);
  const said = things.map(({ kind, name, newest = '', on = '' }) =>
    [kind, name, newest, on].join(' ').trim(),
  );
  assert.deepEqual(said.sort(), [
    `action one/act 7.1.0 ${on(10)}`,
    'ends old-model  2027-03-01',
    'fault node',
    'fault silent',
    'gone macos-25',
    `node node 26.2.0 ${on(20)}`,
    `package @some/thing 1.10.0 ${on(9)}`,
    `program model-server 200 ${on(8)}`,
    `read data/a.json  ${on(32)}`,
    `swift two/db 7.10.0 ${on(60)}`,
    'system Xcode 27.3',
    'system ubuntu 26.04',
  ]);
  // What it says is what the job that writes takes.
  assert.doesNotThrow(() => readList(JSON.stringify({ day, things, unread })));
});

test('upkeep.look: other roots are named, and a page that has changed its form is no good news', async () => {
  const other = {
    ...PAGES,
    'main/targets/trusted_root.json': { b: [{ rawBytes: 'two' }, { rawBytes: 'three' }] },
    'main/README.md': 'All is new here.',
    'nodejs.org/dist/index.json': [],
  };
  const { things, unread } = await lookAround({ have, ask: asks(other), faults, now: NOW });
  assert.ok(things.some((t) => t.kind === 'roots'));
  assert.deepEqual(unread, ['node', 'machines', 'silent']);
});

test('upkeep.look: a first try is never named, also where its maker has nothing else', async () => {
  const tries = [
    release('b300', 30, early),
    release('b299', 40, early),
    release('b298', 50, { draft: true }),
  ];
  const other = { ...PAGES, 'three/server/releases?per_page=100&page=1': tries };
  const { things, unread } = await lookAround({ have, ask: asks(other), faults, now: NOW });
  assert.deepEqual(
    things.filter((t) => t.name === 'model-server'),
    [],
  );
  assert.deepEqual(unread, ['model-server', 'silent']);
});

const TRIES = 'three/server/releases?per_page=100&page=1';
/** The server of the list, whose maker was seen to mark every release as a first try. */
const server = { name: 'model-server', repository: 'three/server', have: 'b100' };
const marksAll = { ...server, allMarkedFirstTry: on(60) };
const ofServer = async (page: object[], more: Partial<Have> = {}) => {
  const all = { ...have, programs: [marksAll], ...more };
  const list = await lookAround({ have: all, ask: asks({ ...PAGES, [TRIES]: page }), faults, now: NOW });
  const said = list.things
    .filter(({ kind }) => kind === 'program' || kind === 'marks')
    .map(({ kind, name, newest = '', on = '' }) => [kind, name, newest, on].join(' '));
  return { list, said, unread: list.unread.filter((name) => name !== 'silent') };
};

test('upkeep.marks: where the maker marks every release as a first try, those count, and a draft does not', async () => {
  const page = [
    release('b301', 3, early),
    release('b300', 8, early),
    release('b299', 9, early),
    release('b400', 30, { ...early, draft: true }),
    release('b399', 30, { draft: true }),
    // From before the day on which that was seen.
    release('b90', 100),
  ];
  const { said, unread } = await ofServer(page);
  assert.deepEqual([said, unread], [[`program model-server 300 ${on(8)}`], []]);
  // The word is for that one maker. Another one with the same page has nothing to name.
  const other = { ...server, name: 'other-server' };
  const both = await ofServer(page.slice(0, 5), { programs: [marksAll, other] });
  assert.deepEqual([both.said, both.unread], [said, ['other-server']]);
  // A page of drafts alone, or of what is younger than a week, is still nothing that could be read.
  assert.deepEqual((await ofServer([release('b301', 3, early)])).unread, ['model-server']);
});

test('upkeep.marks: one release without the mark, and only those without it count, and the entry has to change', async () => {
  const marked = [release('b300', 8, early), release('b299', 9, early)];
  const old = await ofServer([...marked, release('b250', 20)]);
  assert.deepEqual(old.said, [`marks model-server  ${on(20)}`, `program model-server 250 ${on(20)}`]);
  // One of this week is not named, and shows it all the same.
  const young = await ofServer([release('b301', 2), ...marked]);
  assert.deepEqual([young.said, young.unread], [[`marks model-server  ${on(2)}`], []]);
  // It may stand on a later page than the first that counts.
  const full = Array.from({ length: 100 }, (_, i) => release(`b${400 - i}`, 8, early));
  const later = await ofServer(full);
  assert.deepEqual(later.said, [`marks model-server  ${on(8)}`, `program model-server 200 ${on(8)}`]);
  const words = wordsOf(readList(JSON.stringify(young.list))) ?? '';
  assert.match(
    words,
    /^- `model-server`: its maker no longer .* Take `allMarkedFirstTry` out of its entry in `tools\/pinned-tools\.json`\.$/m,
  );
  assert.ok(words.indexOf('Needed now') < words.indexOf('allMarkedFirstTry'));
});

test('upkeep.marks: with that word the issue closes by itself once all is up to date', async () => {
  const calm: Have = {
    ...{ ...have, node: '26.2.0', systems: ['ubuntu-26.04'], actions: [], swift: [], ends: [], read: [] },
    packages: [{ name: '@some/thing', have: '1.10.0' }],
  };
  const pages = {
    ...PAGES,
    'nodejs.org/dist/index.json': [{ version: 'v26.2.0', date: on(20), security: false }],
    [TRIES]: [release('b301', 3, early), release('b300', 8, early)],
  };
  const { send, there } = issues();
  const month = async (program: Have['programs'][number]): Promise<string> => {
    const now = { have: { ...calm, programs: [{ ...program, have: 'b300' }] }, now: NOW };
    const list = await lookAround({ ...now, ask: asks(pages), faults: () => Promise.resolve([]) });
    return writeIssue(send, readList(JSON.stringify(list)));
  };
  assert.equal(await month(server), 'written');
  assert.match(there[0]?.body ?? '', /## Not known[^#]*`model-server`/);
  assert.equal(await month(server), 'brought up to date', 'without it the issue would stay for ever');
  assert.equal(await month(marksAll), 'closed, as nothing is left to do');
  assert.deepEqual([there.length, there[0]?.state], [1, 'closed']);
  assert.equal(await month(marksAll), 'nothing is left to do');
});

test('upkeep.look: an answer without days that can be read is named, and is not "nothing new"', async () => {
  const nodes = PAGES['nodejs.org/dist/index.json'] as object[];
  const forms: [name: string, page: string, answer: unknown][] = [
    ['@some/thing', '@some%2fthing', { time: {} }],
    ['@some/thing', '@some%2fthing', { time: { created: ago(900), modified: ago(1) } }],
    ['@some/thing', '@some%2fthing', { time: { '1.9.0': ago(50), '1.10.0': 'last week' } }],
    ['@some/thing', '@some%2fthing', { time: { '1.10.0': { at: ago(9) } } }],
    ['node', 'nodejs.org/dist/index.json', nodes.map((one) => ({ ...one, date: 'soon' }))],
    ['one/act', 'one/act/releases?per_page=100&page=1', [{ ...release('v7.1.0', 10), published_at: null }]],
    ['one/act', 'one/act/releases?per_page=100&page=1', [{ tag_name: 'v7.1.0', published_at: ago(10) }]],
    // Days that are not in the calendar. `Date` alone takes some of them for one of the next month.
    ...['2026-02-31', '2026-11-31T10:00:00Z', '2026-02-29T10:00:00.000Z', '2026-13-01'].flatMap(
      (at): [string, string, unknown][] => [
        ['@some/thing', '@some%2fthing', { time: { '1.9.0': ago(50), '1.10.0': at } }],
        ['node', 'nodejs.org/dist/index.json', nodes.map((one) => ({ ...one, date: at }))],
        ['one/act', 'one/act/releases?per_page=100&page=1', [release('v7.1.0', 0, { published_at: at })]],
      ],
    ),
  ];
  for (const [name, page, answer] of forms) {
    const ask = asks({ ...PAGES, [page]: answer });
    const { things, unread } = await lookAround({ have, ask, faults, now: NOW });
    const what = `${name}: ${JSON.stringify(answer)}`;
    assert.ok(unread.includes(name), what);
    assert.ok(!things.some((t) => t.name === name), what);
  }
});

test('upkeep.look: a day in our own files that is not in the calendar is named as well', async () => {
  const ours: Have = {
    ...have,
    programs: [{ ...server, allMarkedFirstTry: '2026-02-31' }],
    ends: [{ name: 'old-model', have: 'listed', on: '2026-02-31' }],
    read: [{ file: 'data/a.json', on: '2026-02-31' }],
  };
  const { things, unread } = await lookAround({ have: ours, ask: asks(), faults, now: NOW });
  assert.deepEqual(unread.sort(), ['data/a.json', 'model-server', 'old-model', 'silent']);
  assert.deepEqual(
    things.filter((t) => unread.includes(t.name) && t.kind !== 'fault'),
    [],
  );
});

test('upkeep.look: a first try is named by no source, whatever it calls it', async () => {
  const [, ...calm] = PAGES['nodejs.org/dist/index.json'] as object[];
  const other = {
    ...PAGES,
    // Old enough, newer than all else, and with a repair of a fault that the full one of today would have too.
    'nodejs.org/dist/index.json': [
      { version: 'v26.4.0-rc.1', date: on(20), security: true },
      ...calm.map((one) => ({ ...one, security: false })),
    ],
    'one/act/releases?per_page=100&page=1': [release('v7.2.0-rc.1', 20), release('v7.1.0', 10)],
    '@some%2fthing': { time: { '1.11.0-rc.1': ago(20), '1.10.0': ago(9) } },
    'main/README.md': 'Ask for `ubuntu-24.04`, `ubuntu-26.04-beta`, `macos-25` or `xcode-27`.',
    'xcode-27-arm64-Readme.md': '/Applications/Xcode_27.2.app /Applications/Xcode_27.3_beta.app',
  };
  const { things, unread } = await lookAround({ have, ask: asks(other), faults, now: NOW });
  const named = things.flatMap((t) => (t.newest === undefined ? [] : [`${t.name} ${t.newest}`]));
  assert.deepEqual(named.sort(), [
    '@some/thing 1.10.0',
    'model-server 200',
    'node 26.2.0',
    'one/act 7.1.0',
    'two/db 7.10.0',
  ]);
  assert.ok(!things.some((t) => t.kind === 'fault' && t.name === 'node'));
  assert.deepEqual(unread, ['silent']);
  // Where there is nothing else, that is not "nothing new".
  const alone = { ...PAGES, 'nodejs.org/dist/index.json': [{ version: 'v26.4.0-rc.1', date: on(20) }] };
  assert.ok((await lookAround({ have, ask: asks(alone), faults, now: NOW })).unread.includes('node'));
});

test('upkeep.held: what waits for a stated reason is named and keeps no issue open, for 90 days or until a fault', async () => {
  const calm: Have = {
    ...{ ...have, node: '26.2.0', systems: ['ubuntu-26.04'], actions: [], swift: [], ends: [], read: [] },
    packages: [{ name: '@some/thing', have: '1.10.0' }],
  };
  const pages = {
    ...PAGES,
    'nodejs.org/dist/index.json': [{ version: 'v26.2.0', date: on(20), security: false }],
    [TRIES]: [release('b300', 8, early)],
  };
  const { send, there } = issues();
  const holds = (days: number) => ({ ...marksAll, held: { why: 'It was measured.', looked: on(days) } });
  const month = async (program: Have['programs'][number], more: Partial<Have> = {}, faulty = false) => {
    const found = faulty ? [{ name: 'model-server', have: 'b100' }] : [];
    const list = await lookAround({
      ...{ have: { ...calm, programs: [program], ...more }, ask: asks(pages), now: NOW },
      faults: () => Promise.resolve(found),
    });
    return writeIssue(send, readList(JSON.stringify(list)));
  };
  const text = (): string => there[0]?.body ?? '';
  const line = /^- `model-server` `b100`: held until (\S+)\. `300` is out\.$/m;
  assert.equal(await month(holds(1)), 'nothing is left to do', 'and what is held alone writes none');
  assert.equal(there.length, 0);
  // Without a stated reason it keeps the issue open, as before.
  assert.equal(await month(marksAll), 'written');
  assert.match(text(), /## Can wait[^#]*### Programs that come along\s+- `model-server`/);
  assert.equal(await month(holds(1)), 'closed, as nothing is left to do');
  assert.equal(there[0]?.state, 'closed');
  assert.equal(line.exec(text())?.[1], on(-89), 'the last text names it');
  assert.doesNotMatch(text(), /## Can wait|## Needed now/);
  // Beside other work it is named too, and that work alone keeps the issue open.
  const other = { packages: [{ name: '@some/thing', have: '1.9.0' }] };
  assert.equal(await month(holds(89), other), 'brought up to date');
  assert.equal(there[0]?.state, 'open');
  assert.match(text(), /`@some\/thing` `1\.9\.0`/);
  assert.match(text(), line);
  assert.equal(await month(holds(89)), 'closed, as nothing is left to do');
  // It ends by itself.
  assert.equal(await month(holds(90)), 'brought up to date');
  assert.match(text(), /## Can wait[^#]*### Programs that come along\s+- `model-server`/);
  assert.equal(await month(holds(1)), 'closed, as nothing is left to do');
  assert.equal(await month(holds(1), {}, true), 'brought up to date');
  assert.match(text(), /## Needed now\s+- `model-server` `b100` has a published fault\./);
  assert.match(text(), /## Can wait[^#]*### Programs that come along\s+- `model-server`/);
  // Nobody can say how long it still holds.
  const undated = { ...marksAll, held: { why: 'It was measured.', looked: '2026-02-31' } };
  await month(undated);
  assert.match(text(), /## Not known[^#]*`model-server`/);
});

test('upkeep.look: it reads all that this repository stands on', () => {
  const ours = haveOf(ROOT);
  assert.match(ours.node, /^\d+\.\d+\.\d+$/);
  assert.match(ours.xcode, /^\d+\.\d+$/);
  for (const [what, all] of Object.entries({ ...ours, roots: Object.keys(ours.roots as object) }))
    assert.ok(all.length > 0, what);
  assert.ok(ours.packages.some((p) => p.name === '@anthropic-ai/claude-agent-sdk'));
  assert.deepEqual(
    ours.programs.map((p) => p.name).filter((n) => n === 'gitleaks'),
    ['gitleaks'],
  );
  // One maker marks each of theirs, and only of that one we say so.
  assert.deepEqual(
    ours.programs.flatMap((p) => (p.allMarkedFirstTry === undefined ? [] : [[p.name, p.repository]])),
    [['llama-server', 'ggml-org/llama.cpp']],
  );
  for (const { allMarkedFirstTry: seen } of ours.programs) assert.ok(seen === undefined || isDay(seen), seen);
  // Whatever is held says why, and since when somebody last looked at that.
  const held = ours.programs.flatMap((p) => (p.held === undefined ? [] : [{ name: p.name, ...p.held }]));
  assert.deepEqual(
    held.map((h) => h.name),
    ['llama-server'],
  );
  for (const { why, looked } of held) assert.ok(why.length > 20 && isDay(looked), looked);
});

test('upkeep.apart: the job that looks writes nothing, and the one that writes installs nothing', () => {
  interface Job {
    permissions?: Record<string, string>;
    needs?: string;
    if?: string;
    steps: { uses?: string; run?: string }[];
  }
  const { jobs } = parsed(readFileSync(join(ROOT, '.github/workflows/upkeep.yml'), 'utf8')) as {
    jobs: Record<string, Job>;
  };
  assert.deepEqual(Object.keys(jobs), ['look', 'write']);
  const { look, write } = jobs as { look: Job; write: Job };
  assert.equal(look.permissions, undefined);
  assert.deepEqual(write.permissions, { contents: 'read', issues: 'write' });
  assert.deepEqual([write.needs, write.if], ['look', "github.ref == 'refs/heads/main'"]);
  assert.deepEqual(
    write.steps.map((s) => s.run ?? s.uses?.split('@')[0]),
    ['actions/checkout', 'actions/setup-node', 'node tools/src/upkeep/write.ts'],
  );
  // Nothing is installed there, so its files may use what lies beside them and nothing else.
  for (const name of ['write', 'issue', 'list']) {
    const text = readFileSync(join(ROOT, `tools/src/upkeep/${name}.ts`), 'utf8');
    const from = [...text.matchAll(/(?:from|import\() ?'([^']+)'/g)].map(([, path = '']) => path);
    assert.deepEqual(
      from.filter((path) => !['./issue.ts', './list.ts'].includes(path)),
      [],
      name,
    );
  }
});
