import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import type { JsonObject } from '@xinu/proto';
import { helperMethods } from '@xinu/proto/validators';
import { align, changedLines, likeness } from '../../src/file-jobs/checks/compare.ts';
import { KINDS, optionsOf } from '../../src/file-jobs/options.ts';
import { type Drawn, isSame, pngSize } from '../../src/file-jobs/picture.ts';
import {
  APPS,
  type HostState,
  NOT_YET,
  ROUTES,
  type RouteRow,
  choose,
  stateOf,
} from '../../src/file-jobs/routes.ts';
import { png } from './support/pdfs.ts';

const ROOT = join(import.meta.dirname, '../../..');
const GOOD: Record<string, [JsonObject, number]> = {
  'pdf.pages': [{ kind: 'pdf.pages', take: [{ input: 1, pages: '1-3, 7' }] }, 1],
  'pdf.ocr': [{ kind: 'pdf.ocr', languages: ['de-DE'] }, 1],
  'pdf.to_images': [{ kind: 'pdf.to_images', pages: '1', maxEdge: 1600 }, 1],
  'pdf.compare': [{ kind: 'pdf.compare' }, 2],
};

test('options.closed: an unknown field, a wrong type and a value over a limit are refused for every kind', () => {
  const refused = (o: JsonObject, inputs = 1): void =>
    assert.throws(() => optionsOf(o, inputs), { code: 'invalid_argument' }, JSON.stringify(o));
  for (const kind of KINDS) {
    const [good, inputs] = GOOD[kind] ?? assert.fail(`no example of ${kind}`);
    assert.equal(optionsOf(good, inputs).kind, kind);
    for (const more of [{ script: 'x' }, { app: 'acrobat' }, { route: 'app' }, { checks: [] }])
      refused({ ...good, ...more }, inputs);
    // What belongs to another kind is no part of this one.
    for (const [other, [theirs]] of Object.entries(GOOD))
      if (other !== kind)
        for (const [k, v] of Object.entries(theirs))
          if (k !== 'kind' && !(k in good)) refused({ ...good, [k]: v }, inputs);
    refused(good, inputs + 1);
  }
  refused({ kind: 'pdf.print' });
  refused({});
  const take = (...all: JsonObject[]): JsonObject => ({ kind: 'pdf.pages', take: all });
  refused(take());
  refused(take({ input: '1', pages: '1' }));
  refused(take({ input: 11, pages: '1' }));
  refused(take({ input: 2, pages: '1' }));
  refused(take({ input: 1, pages: 'all' }));
  refused(take({ input: 1, pages: '1', rotate: 45 }));
  refused(take({ input: 1, pages: '1' }), 2);
  refused({ kind: 'pdf.ocr', languages: 'de' });
  refused({ kind: 'pdf.ocr', languages: ['../de'] });
  refused({ kind: 'pdf.to_images', pages: '1', maxEdge: 5000 });
  refused({ kind: 'pdf.to_images', pages: '1' });
});

test('route.off_never_runs: a row that is off is never chosen, and nothing exists that could run one', () => {
  const at = { version: '27.3.0', state: 'unlocked' } as const;
  for (const kind of KINDS) {
    const got = choose(kind, at);
    assert.ok('row' in got && got.row.on && got.row.checks.length > 0, kind);
    const off = ROUTES.map((r): RouteRow => ({ ...r, on: false, why: 'it is off' }));
    assert.deepEqual(choose(kind, at, off), { notYet: kind });
    assert.throws(() => choose(kind, { ...at, version: '26.1' }), { code: 'route_unavailable' });
    assert.throws(() => choose(kind, at, []), { code: 'route_unavailable' });
  }
  assert.deepEqual(
    APPS.map((a) => [a.app, a.on]),
    [
      ['acrobat', false],
      ['office', false],
    ],
  );
  for (const { app, why, nearest } of APPS)
    assert.deepEqual(NOT_YET[app], { kind: 'not_allowed', what: `${why}.`, nearest });
  const ops = Object.keys(helperMethods).filter((m) => m.startsWith('docs.'));
  assert.deepEqual(ops.sort(), ['docs.cancel', 'docs.start', 'docs.status']);
  // No field of a step names a program, a script or a path.
  const start = { jobId: `fjb_${'0'.repeat(26)}`, step: 'a', op: 'render', files: ['input-1'] };
  const { params } = helperMethods['docs.start'];
  assert.equal(params(start), true);
  for (const more of [
    { app: 'x' },
    { script: 'x' },
    { op: 'open' },
    { files: ['../input-1'] },
    { files: ['/etc/hosts'] },
  ])
    assert.equal(params({ ...start, ...more }), false, JSON.stringify(more));
});

test('a job of the same Mac is asked for the one thing that the owner has to do while its row needs that', () => {
  const [row] = ROUTES;
  assert.ok(row !== undefined);
  const rows: RouteRow[] = [{ ...row, states: ['unlocked'] }];
  assert.deepEqual(choose(row.kind, { version: '27.0', state: 'locked' }, rows), { notYet: 'unlock' });
  const both: RouteRow[] = [{ ...row, states: ['unlocked', 'locked'] }];
  assert.ok('row' in choose(row.kind, { version: '27.0', state: 'locked' }, both));
  assert.deepEqual(choose(row.kind, { version: '27.0', state: 'away' }, both), { notYet: 'unlock' });
});

test('locked.measured: behind the lock are the kinds that E10 has measured on the host, and no other', () => {
  const open = (state: HostState): string[] =>
    ROUTES.filter((r) => r.on && r.states.includes(state)).map((r) => r.kind);
  assert.deepEqual(open('locked'), ['pdf.pages', 'pdf.ocr', 'pdf.to_images', 'pdf.compare']);
  assert.deepEqual(open('away'), []);
  const said = readFileSync(join(ROOT, 'docs/plan/spike-results/E10.md'), 'utf8');
  const table = said.slice(said.indexOf('## What the locked run opens')).split('\n## ')[0] ?? '';
  const opens = table.split('\n').filter((l) => l.trimEnd().endsWith('| opens |'));
  assert.deepEqual(
    opens.map((l) => /^\| `([^`]+)`/.exec(l)?.[1]),
    open('locked'),
  );
});

test('locked.state: only this account at its own locked screen is the lock that was measured', () => {
  const of = (loggedIn: boolean, onConsole: boolean, locked: boolean): HostState =>
    stateOf({ loggedIn, onConsole, locked, displayOn: !locked });
  assert.equal(of(true, true, true), 'locked');
  assert.equal(of(true, true, false), 'unlocked');
  assert.equal(of(true, false, true), 'away', 'another account is at the locked screen');
  for (const [onConsole, locked] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const)
    assert.equal(of(false, onConsole, locked), 'away', 'nobody is signed in');
});

test('two pictures are equal up to a thousandth of their dots, and only a named place may differ', async () => {
  const [wide, high] = [100, 100];
  const drawn = (paint: (x: number, y: number) => number): Drawn => {
    const dots = Buffer.alloc(wide * high * 3);
    for (let i = 0; i < wide * high; i++) dots.fill(paint(i % wide, Math.floor(i / wide)), i * 3, i * 3 + 3);
    return { bytes: deflateRawSync(dots), size: [wide, high] };
  };
  const white = drawn(() => 255);
  assert.ok(
    await isSame(
      white,
      drawn(() => 255),
    ),
  );
  assert.ok(
    await isSame(
      white,
      drawn(() => 245),
    ),
    'a step that no eye sees',
  );
  assert.ok(
    await isSame(
      white,
      drawn((x, y) => (y === 0 && x < 10 ? 0 : 255)),
    ),
  );
  assert.ok(
    !(await isSame(
      white,
      drawn((x, y) => (y === 0 && x < 11 ? 0 : 255)),
    )),
  );
  const stamped = drawn((x, y) => (x >= 20 && x < 40 && y >= 50 && y < 60 ? 0 : 255));
  assert.ok(!(await isSame(white, stamped)));
  assert.ok(await isSame(white, stamped, [[0.2, 0.5, 0.4, 0.6]]));
  assert.ok(!(await isSame(white, stamped, [[0.6, 0.5, 0.8, 0.6]])));
  assert.ok(!(await isSame(white, { ...white, size: [50, 200] })));
  assert.ok(!(await isSame(white, { ...white, size: [200, 200] })), 'fewer dots than were said');
  await assert.rejects(isSame(white, { bytes: deflateRawSync(Buffer.alloc(1e6)), size: [wide, high] }));
  assert.deepEqual(pngSize(png(31, 17, [1, 2, 3])), [31, 17]);
  assert.equal(pngSize(Buffer.from('%PDF-1.7 and more than that')), null);
});

test('pages of two versions stand side by side by what they say, and a line that has changed is found', async () => {
  const [was, now] = ['abcdef', 'abXdeYf'];
  const pairs = await align(was.length, now.length, (i, j) => (was[i] === now[j] ? 2 : 0));
  assert.deepEqual(
    pairs
      .map((p) => `${p.was === undefined ? '-' : was[p.was]}${p.now === undefined ? '-' : now[p.now]}`)
      .sort(),
    ['aa', 'bb', 'c-', '-X', 'dd', 'ee', '-Y', 'ff'].sort(),
  );
  assert.deepEqual(changedLines('one\ntwo\nthree\nfour', 'one\n2\nthree\nfour\nfive'), {
    ...{ gone: ['two'], added: ['2', 'five'] },
  });
  assert.deepEqual(changedLines('a  b\n\nc', 'a b\nc'), { gone: [], added: [] });
  assert.equal(likeness(new Set(['a', 'b']), new Set(['b', 'c', 'd'])), 0.25);
  assert.equal(likeness(new Set(), new Set()), 0);
});
