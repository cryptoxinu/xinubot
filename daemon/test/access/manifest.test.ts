import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HealthResult } from '@xinu/proto';
import { Manifests } from '../../src/access/covers.ts';
import { type Manifest, type OnRow, MANIFESTS, digestOf, readManifests } from '../../src/access/manifest.ts';
import { PRESENT } from '../../src/access/rows.ts';
import { permissionsRow } from '../../src/access/setup.ts';

const row = (rowId: string, operation: string, more: Partial<OnRow> = {}): OnRow =>
  ({
    ...{ rowId, kind: 'operation', tool: 'files', operation, reach: 'own', effect: 'by_call', lane: 'L07' },
    ...more,
  }) as OnRow;
const manifest = (id: number, on: OnRow[]): Manifest => ({ id, on, never: [] });
const build = (...all: Manifest[]): Manifests => new Manifests(new Map(all.map((m) => [digestOf(m), m])));

/** `search` became wider, `list` is new, and `read` now reaches others. */
const ONE = manifest(1, [row('read.1', 'read'), row('search.1', 'search'), row('same.1', 'same')]);
const TWO = manifest(2, [
  ...[row('read.2', 'read', { reach: 'others' }), row('search.2', 'search'), row('same.1', 'same')],
  row('list.1', 'list'),
]);

test('manifest.covers: what was signed, and nothing that changed since', () => {
  const [one, two] = [digestOf(ONE), digestOf(TWO)];
  const now = build(ONE, TWO);
  assert.deepEqual(now.current(), { digest: two, manifest: TWO });
  const covered = (m: Manifests, digest: string): string[] =>
    ['read', 'search', 'same', 'list'].filter((op) => m.covers(digest, 'files', op, 'own'));
  assert.deepEqual(covered(build(ONE), one), ['read', 'search', 'same']);
  assert.deepEqual(covered(now, one), ['same'], 'only the row that is the same in both');
  assert.deepEqual(covered(now, two), ['read', 'search', 'same', 'list']);
  assert.equal(now.covers(two, 'files', 'read', 'others'), true);
  assert.equal(now.covers(two, 'files', 'same', 'others'), false, 'a row for the own does not reach others');
  assert.equal(now.covers(two, 'other', 'same', 'own'), false);
  assert.deepEqual(
    now.added(one).map((r) => r.rowId),
    ['read.2', 'search.2', 'list.1'],
  );
  assert.deepEqual(now.added(two), []);
});

test('manifest.rollback: an older build with a newer signed digest covers nothing it does not hold', () => {
  const [old, newer] = [build(ONE), digestOf(TWO)];
  assert.equal(old.byDigest(newer), undefined);
  for (const op of ['read', 'search', 'same', 'list'])
    assert.equal(old.covers(newer, 'files', op, 'own'), false);
  // Forward again: the signature holds as before.
  assert.equal(build(ONE, TWO).covers(newer, 'files', 'same', 'own'), true);
});

function folder(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), 'xinu-manifests-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('manifest.files: a build whose manifest was changed does not start, and one without any neither', (t) => {
  const at = folder(t);
  assert.throws(() => new Manifests(readManifests(at)), /no manifest/);
  writeFileSync(join(at, `${digestOf(ONE)}.json`), JSON.stringify(ONE));
  writeFileSync(join(at, 'shipped.json'), '[]');
  assert.deepEqual([...readManifests(at).values()], [ONE]);
  writeFileSync(join(at, `${digestOf(ONE)}.json`), JSON.stringify(TWO));
  assert.throws(() => readManifests(at), /is not what it was/);
});

test('manifest.sheet: every row has its sentence, and each sentence stands there once', () => {
  const m = new Manifests(readManifests(MANIFESTS));
  assert.deepEqual(m.current().manifest, PRESENT);
  const { on, off } = m.sheet();
  assert.ok(on.length > 5 && on.length < PRESENT.on.length);
  assert.equal(new Set(on).size, on.length);
  assert.ok(off.length > 5 && off.length <= PRESENT.never.length);
  assert.equal(new Set(off).size, off.length);
  for (const line of [...on, ...off]) assert.doesNotMatch(line, /[\n_]|\u2014/, 'plain words on one line');
  const [first] = PRESENT.on;
  assert.ok(first !== undefined);
  assert.deepEqual(m.sheet([first]).on, [m.wordsFor(first)]);
});

test('setup.row: next with the count, then done', () => {
  const namespace = (name: string, machines: 'host' | 'node' = 'host'): OnRow => ({
    ...{ rowId: `${name}.1`, kind: 'namespace', namespace: name, machines, lane: 'L36' },
  });
  const m = manifest(1, [
    ...[row('read.1', 'read'), namespace('apple.calendar'), namespace('apple.contacts')],
    ...[namespace('files'), namespace('desktop', 'node')],
  ]);
  const health = (calendar: string, contacts?: string): HealthResult =>
    ({
      namespaces: [
        { name: 'apple.calendar', switchOn: false, permission: calendar },
        { name: 'files', switchOn: true, permission: 'not_needed' },
        ...(contacts === undefined ? [] : [{ name: 'apple.contacts', switchOn: true, permission: contacts }]),
      ],
    }) as unknown as HealthResult;
  const said = (h: HealthResult | null): string => {
    const { state, reason = '' } = permissionsRow(m, h);
    return `${state}: ${reason}`;
  };
  assert.match(said(null), /^next: Xinu Host .* does not answer/);
  // What nobody can read counts as missing.
  assert.match(said(health('not_asked')), /^next: 2 permissions are/);
  assert.match(said(health('ok', 'missing')), /^next: One permission is/);
  // Turned off by the owner at the Mac: that is their choice, and nothing is missing.
  assert.deepEqual(permissionsRow(m, health('ok', 'ok')), { state: 'done' });
  // A list that names no permission has none to wait for, also while Xinu Host does not answer.
  assert.deepEqual(permissionsRow(manifest(2, [row('read.1', 'read')]), null), { state: 'done' });
});
