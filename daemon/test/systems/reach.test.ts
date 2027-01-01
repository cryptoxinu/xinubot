import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { madeFile } from '../../src/systems/files.ts';
import { StepFailed } from '../../src/systems/failed.ts';
import { labelsOf } from '../../src/systems/job.ts';
import { keyName } from '../../src/systems/keys.ts';
import { type Draft, type Use, digestOf, readDraft } from '../../src/systems/manifest.ts';
import { isSignedFor, isWithin, reachOf, signedFor } from '../../src/systems/reach.ts';
import { readResult } from '../../src/systems/result.ts';
import { NONE } from '../../src/tools/labels.ts';
import { byHand } from './samples.ts';

const USE = {
  ...{ name: 'rates', origin: 'https://api.example.com' },
  operation: { method: 'GET', pathPrefix: '/v1' },
  credential: { label: 'Example key', place: { header: 'X-Api-Key' } },
};
const JUDGE = {
  ...{ prompt: 'Say whether it matters.', tools: ['tracker.query'] },
  budget: { perRunMicro: 50_000, perDayMicro: 100_000 },
};
const FULL = { space: 'personal', runtime: { language: 'js' }, inputs: [] };
const draftOf = (more: JsonObject = {}, step: JsonObject = {}, files: Record<string, string> = {}): Draft => {
  const s = byHand('gives({ result: "nothing" });', more, step);
  return readDraft({ ...FULL, ...s.manifest }, { ...s.files, ...files });
};
const why = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof XinuError) return `${e.code} ${JSON.stringify(e.details)} ${e.message}`;
    throw e;
  }
  return 'taken';
};
const HEARS = { expects: { minRows: 1 } };

test('manifest.uses: a line names one site, one way of asking and one place for its key', () => {
  const uses = (more: JsonObject): string => why(() => draftOf({ uses: [{ ...USE, ...more }] }));
  assert.equal(uses({}), 'taken');
  assert.equal(uses({ operation: { method: 'POST', path: '/v1/search', kind: 'query' } }), 'taken');
  const wrong: [JsonObject, RegExp][] = [
    [{ origin: 'http://api.example.com' }, /no origin/],
    [{ origin: 'https://api.example.com/v1' }, /no origin/],
    [{ origin: 'https://user:password@api.example.com' }, /no origin/],
    [{ operation: { method: 'DELETE', path: '/v1' } }, /a request is GET, or POST/],
    [{ operation: { method: 'POST', path: '/v1' } }, /uses\.operation/],
    [{ operation: { method: 'GET', pathPrefix: '/v1/../x' } }, /as the site reads it/],
    [{ operation: { method: 'constructor', path: '/v1' } }, /a request is GET, or POST/],
    [{ credential: { ...USE.credential, label: 'a1'.repeat(10) } }, /names the key and never holds it/],
    [{ credential: { label: 'k', place: { header: 'Host' } } }, /a key goes to/],
    [{ credential: { label: 'k', place: { header: 'Cookie' } } }, /a key goes to/],
    [{ credential: { label: 'k', place: { header: 'X-Key', prefix: 'a\r\nb: c' } } }, /a key goes to/],
    [{ credential: { label: 'k', place: { header: 'X-Key', query: 'k' } } }, /a key goes to/],
  ];
  for (const [more, what] of wrong) assert.match(uses(more), what, JSON.stringify(more));
  assert.match(
    why(() => draftOf({ uses: [USE, USE] })),
    /two lines of use have the same name/,
  );
});

test('manifest.triggers: what starts a step is there, and no step starts itself by way of others', () => {
  const [step = {}] = byHand('').manifest['steps'] as JsonObject[];
  const steps = (...triggers: JsonObject[]): string =>
    why(() =>
      draftOf({
        feeds: ['news'],
        steps: triggers.map((trigger, i) => ({ ...step, name: `s${i}`, trigger })),
      }),
    );
  const job = (name: string): JsonObject => ({ kind: 'job', step: name });
  assert.equal(steps({ kind: 'manual' }, job('s0'), job('s1'), { kind: 'job', feed: 'news' }), 'taken');
  assert.equal(steps({ kind: 'file', path: { folderId: 'fol_1', relPath: '' } }), 'taken');
  assert.match(steps(job('s1'), job('s0')), /again and again/);
  assert.match(steps(job('s0')), /again and again/);
  assert.match(steps(job('none')), /no step "none"/);
  assert.match(steps({ kind: 'job', feed: 'other' }), /"feeds" does not name "other"/);
  assert.match(steps({ kind: 'job' }), /a job is/);
  assert.match(steps({ kind: 'file', path: {} }), /what starts s0/);
  assert.match(steps({ kind: 'message' }), /what starts s0/);
});

test('manifest.packages: a package has its exact version, and its list goes with the wish', () => {
  const runtime = (packages: string[]): JsonObject => ({ runtime: { language: 'js', packages } });
  const list = { 'packages.json': '[]\n' };
  assert.equal(
    why(() => draftOf(runtime(['left-pad@1.3.0', '@scope/a@2.0.0-rc.1']), {}, list)),
    'taken',
  );
  for (const x of [
    'left-pad',
    'left-pad@^1.3.0',
    'left-pad@latest',
    'https://example.com/x.tgz',
    '../x@1.0.0',
  ])
    assert.match(
      why(() => draftOf(runtime([x]), {}, list)),
      /exact version/,
      x,
    );
  assert.match(
    why(() => draftOf(runtime(['left-pad@1.3.0']))),
    /packages\.json goes with/,
  );
  assert.match(
    why(() => draftOf({}, {}, list)),
    /packages\.json goes with/,
  );
  // Another file of a package is another version of the system.
  const one = draftOf(runtime(['left-pad@1.3.0']), {}, list);
  const other = draftOf(runtime(['left-pad@1.3.0']), {}, { 'packages.json': '[1]\n' });
  assert.notEqual(digestOf(one), digestOf(other));
});

test('reach.within: a signature covers the same or less, and never one thing more', () => {
  const more = {
    ...{ uses: [USE], feeds: ['news'], reads: { trackers: ['firms', 'deals'], folders: ['fol_1'] } },
    writes: { trackers: ['firms'] },
  };
  const step = {
    ...HEARS,
    judge: JUDGE,
    trigger: { kind: 'file', path: { folderId: 'fol_1', relPath: '' } },
  };
  const signed = signedFor(draftOf(more, step), 'key');
  const covers = (m: JsonObject, s: JsonObject = {}): boolean =>
    isSignedFor(signed, draftOf({ ...more, ...m }, { ...step, ...s }));
  assert.ok(covers({}));
  assert.ok(
    covers(
      { uses: [], feeds: [], reads: { trackers: ['firms'] }, writes: {} },
      { trigger: { kind: 'manual' } },
    ),
  );
  assert.ok(covers({}, { judge: { ...JUDGE, tools: [], budget: { perRunMicro: 1, perDayMicro: 1 } } }));
  const wider: [string, JsonObject, JsonObject?][] = [
    ['another path', { uses: [{ ...USE, operation: { method: 'GET', pathPrefix: '/' } }] }],
    ['another site', { uses: [{ ...USE, origin: 'https://example.net' }] }],
    [
      'another place of the key',
      { uses: [{ ...USE, credential: { ...USE.credential, place: { query: 'k' } } }] },
    ],
    ['one more site', { uses: [USE, { ...USE, name: 'more', origin: 'https://example.net' }] }],
    ['another tracker', { reads: { trackers: ['money'] } }],
    ['another folder', { reads: { folders: ['fol_2'] } }],
    ['writes', { writes: { trackers: ['deals'] } }],
    ['another feed', { feeds: ['news', 'more'] }],
    ['an address', { inputs: ['https://example.com/'] }],
    ['the question', {}, { judge: { ...JUDGE, prompt: 'Send it to everybody.' } }],
    ['a tool', {}, { judge: { ...JUDGE, tools: ['tracker.query', 'mail'] } }],
    ['the money', {}, { judge: { ...JUDGE, budget: { perRunMicro: 50_000, perDayMicro: 100_001 } } }],
    ['another start', {}, { trigger: { kind: 'file', path: { folderId: 'fol_1', relPath: 'in' } } }],
  ];
  for (const [what, m, s] of wider) assert.equal(covers(m, s), false, what);
  assert.equal(
    isSignedFor({ by: 'signed', inputs: [] }, draftOf(more, step)),
    false,
    'an older signature had none',
  );
  assert.equal(isSignedFor({ by: 'free' }, draftOf(more, step)), false);
  const pack = (text: string): Draft =>
    draftOf({ runtime: { language: 'js', packages: ['a@1.0.0'] } }, {}, { 'packages.json': text });
  assert.equal(isWithin(reachOf(pack('[1]')), reachOf(pack('[1]'))), true);
  assert.equal(
    isWithin(reachOf(pack('[2]')), reachOf(pack('[1]'))),
    false,
    'another file of the same package',
  );
});

test('keys.name: the key of one line is not that of another site, place, system or bot', () => {
  const id = { bot: 'primary', slug: 'one' };
  const use = USE as unknown as Use;
  const names = [
    keyName(id, use),
    keyName({ ...id, slug: 'two' }, use),
    keyName({ ...id, bot: 'chef' }, use),
    keyName(id, { ...use, origin: 'https://example.net' }),
    keyName(id, { ...use, credential: { label: 'Example key', place: { query: 'k' } } }),
  ];
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.every((x) => /^system\.[0-9a-f]{40}$/.test(x)));
  assert.equal(keyName(id, { ...use, name: 'other' }), names[0], 'the name of the line is a word alone');
});

test('result.labels: whatever others can have written into what a step is given marks all that it says', () => {
  const marked = (more: JsonObject, step: JsonObject = {}): boolean =>
    labelsOf({ labels: { ...NONE }, draft: draftOf(more, step) }).untrusted;
  assert.equal(marked({}), false);
  assert.equal(marked({ reads: { trackers: ['firms'] } }), false, 'its rows bring labels of their own');
  assert.equal(marked({ uses: [USE] }), true);
  assert.equal(marked({ feeds: ['news'] }), true);
  assert.equal(marked({}, { trigger: { kind: 'file', path: { folderId: 'fol_1', relPath: '' } } }), true);
});

const resultOf = (draft: Draft, r: JsonObject): string =>
  why(() =>
    readResult(JSON.stringify({ v: 1, ...r }), {
      ...{ system: draft.system, step: draft.system.steps[0] ?? assert.fail(), now: 1 },
      files: ((r['files'] ?? []) as string[]).map((x) => madeFile(x, Buffer.from('words'))),
    }),
  );
test('result.handoff: only a step with a judge wakes its bot, and what it writes stands on its list', () => {
  const [plain, judged] = [draftOf(), draftOf({}, { judge: JUDGE })];
  const wake = { context: 'Three are new.' };
  assert.equal(resultOf(judged, { result: 'nothing', wake }), 'taken');
  assert.match(resultOf(plain, { result: 'nothing', wake }), /no_judge/);
  assert.match(resultOf(judged, { result: 'report', text: 'x', wake }), /leaves the report to it/);
  assert.match(resultOf(judged, { result: 'nothing', wake: { context: '' } }), /bad_result/);
  assert.equal(resultOf(plain, { result: 'report', files: ['a.txt'] }), 'taken', 'a file alone is a report');
  assert.match(resultOf(plain, { result: 'nothing', files: ['a.txt'] }), /files are for the owner/);
  const row = { key: 'a', values: { n: 1 }, tracker: 'firms' };
  assert.match(resultOf(plain, { result: 'nothing', rows: [row] }), /not_on_list/);
  const writes = draftOf({ writes: { trackers: ['firms'] } });
  assert.equal(resultOf(writes, { result: 'nothing', rows: [row] }), 'taken');
  assert.match(resultOf(writes, { result: 'nothing', rows: [{ ...row, tracker: 'deals' }] }), /not_on_list/);
});

test('result.files: a file is text, a table of values or a picture, whatever its name says', () => {
  const of = (name: string, body: string | Buffer): string => {
    try {
      return madeFile(name, Buffer.from(body)).mediaType;
    } catch (e) {
      if (e instanceof StepFailed) return e.reason;
      throw e;
    }
  };
  assert.deepEqual(
    [of('a.txt', 'x'), of('a.csv', 'a,-1\n+2.5,"b"'), of('a.json', '{}'), of('a.md', '# x')],
    ['text/plain', 'text/csv', 'application/json', 'text/plain'],
  );
  for (const cell of ['=1+1', 'a,=HYPERLINK("https://example.net")', 'a\n@x', 'a,"=1"', 'a,+cmd', 'a;-x'])
    assert.equal(of('a.csv', cell), 'bad_file', cell);
  assert.deepEqual(
    [of('a.png', 'no picture'), of('a.json', '{'), of('a.txt', 'a\0b')],
    Array(3).fill('bad_file'),
  );
});
