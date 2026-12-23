import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import {
  type Recorded,
  type ResolvedPackage,
  checkLicences,
  licenceAllowed,
  loadRecorded,
  resolvedPackages,
} from '../../src/licences.ts';
import { ROOT } from '../../src/lib.ts';

const pkg = (licence: string | null, shipped = true): ResolvedPackage => ({
  name: 'a',
  version: '1.0.0',
  shipped,
  licence,
});
const exception = { package: 'a', version: '1.0.0', reason: 'a lint tool', expires: '2026-12-31' };

test('licences.table: allowed, refused, and missing or unreadable', () => {
  const allowed = [
    'MIT',
    'MIT-0',
    'Apache-2.0',
    'BSD-2-Clause',
    'BSD-3-Clause',
    '0BSD',
    'ISC',
    'BlueOak-1.0.0',
  ];
  for (const l of [...allowed, '(MIT OR GPL-3.0-only)', 'MIT AND ISC'])
    assert.equal(licenceAllowed(l), true, l);
  const refused = ['GPL-3.0-only', 'MPL-2.0', 'UNLICENSED', 'mit', 'MIT AND GPL-3.0-only'];
  for (const l of [...refused, 'Apache-2.0 WITH LLVM-exception']) assert.equal(licenceAllowed(l), false, l);
  const unreadable = [
    null,
    '',
    '(MIT',
    'MIT ISC',
    'MIT OR )',
    'MIT OR',
    'OR MIT',
    '()',
    'SEE LICENSE IN LICENSE',
    'MIT WITH',
    'MIT WITH )',
    'MIT OR GPL-2.0-only WITH )',
    '(MIT) WITH x',
    'MIT WITH OR ISC',
    'MIT OR GPL-2.0-only WITH Classpath-exception-2.0+',
    'M+IT OR ISC',
    'ISC++ OR MIT',
  ];
  for (const l of unreadable) assert.equal(licenceAllowed(l), null, String(l));
});

test('licences.table: exceptions', () => {
  const rules = (p: ResolvedPackage, e = [exception], day = '2026-12-23'): string[] =>
    checkLicences([p], e, day).map((f) => f.rule);
  assert.deepEqual(rules(pkg('MIT'), []), []);
  assert.deepEqual(rules(pkg('MPL-2.0', false)), []);
  assert.deepEqual(rules(pkg('MPL-2.0', false), []), ['licence-refused']);
  assert.deepEqual(
    rules(pkg(null, false)),
    ['licence-missing'],
    'no exception for a licence nobody can read',
  );
  assert.deepEqual(rules(pkg('MIT OR )', false)), ['licence-missing']);
  assert.deepEqual(rules(pkg('GPL-2.0-only WITH )', false)), ['licence-missing']);
  assert.deepEqual(rules(pkg('GPL-2.0-only WITH Classpath-exception-2.0+', false)), ['licence-missing']);
  assert.deepEqual(rules(pkg('MPL-2.0', false), [exception], '2027-01-01'), ['licence-refused']);
  assert.deepEqual(rules(pkg('MPL-2.0', false), [{ ...exception, reason: '' }]), ['licence-refused']);
  assert.deepEqual(rules(pkg('MPL-2.0', false), [{ ...exception, version: '1.0.1' }]), ['licence-refused']);
  for (const expires of ['2026-13-52', '2027-02-29', '2027-1-1', 'never', '']) {
    assert.deepEqual(rules(pkg('MPL-2.0', false), [{ ...exception, expires }]), ['licence-refused'], expires);
  }
  assert.deepEqual(rules(pkg('MPL-2.0', false), [{ ...exception, expires: '2028-02-29' }]), []);
  assert.deepEqual(
    rules(pkg('MPL-2.0', true)),
    ['licence-refused'],
    'a shipped package never has an exception',
  );
});

test('licences.table: every package of the lock file is checked, on whatever platform', () => {
  const lock = parse(readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8')) as {
    packages: Record<string, unknown>;
  };
  const recorded = loadRecorded(ROOT);
  const all = resolvedPackages(ROOT, recorded);
  assert.deepEqual(all.map((p) => `${p.name}@${p.version}`).sort(), Object.keys(lock.packages).sort());
  assert.equal(all.find((p) => p.name === 'eslint')?.shipped, false);

  const foreign = process.platform === 'win32' ? '@esbuild/linux-x64@' : '@esbuild/win32-x64@';
  const key = Object.keys(recorded).find((k) => k.startsWith(foreign)) ?? '';
  const rules = (r: Recorded): string[] =>
    checkLicences(resolvedPackages(ROOT, r), [], '2026-12-23').map((f) => `${f.rule} ${f.file}`);
  assert.deepEqual(rules(recorded), []);
  const { [key]: entry, ...without } = recorded;
  assert.deepEqual(rules(without), [`licence-missing ${key}`]);
  const other = { ...recorded, [key]: { integrity: 'sha512-other', licence: entry?.licence ?? null } };
  assert.deepEqual(rules(other), [`licence-missing ${key}`], 'the record is of another archive');
});
