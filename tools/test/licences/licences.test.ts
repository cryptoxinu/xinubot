import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ResolvedPackage, checkLicences, licenceAllowed, resolvedPackages } from '../../src/licences.ts';
import { ROOT } from '../../src/lib.ts';

const pkg = (licence: string | null, shipped = true): ResolvedPackage => ({
  name: 'a',
  version: '1.0.0',
  shipped,
  licence,
});
const exception = { package: 'a', version: '1.0.0', reason: 'a lint tool', expires: '2026-12-31' };

test('licences.table: allowed, refused and missing', () => {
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
  for (const l of [...allowed, '(MIT OR GPL-3.0-only)', 'MIT AND ISC']) assert.ok(licenceAllowed(l), l);
  const refused = [
    'GPL-3.0-only',
    'MPL-2.0',
    'UNLICENSED',
    'SEE LICENSE IN LICENSE',
    'mit',
    'MIT AND GPL-3.0-only',
    '',
  ];
  for (const l of [...refused, '(MIT', 'MIT ISC', 'Apache-2.0 WITH LLVM-exception', null]) {
    assert.ok(!licenceAllowed(l), String(l));
  }
});

test('licences.table: exceptions', () => {
  const rules = (p: ResolvedPackage, e = [exception], day = '2026-12-23'): string[] =>
    checkLicences([p], e, day).map((f) => f.rule);
  assert.deepEqual(rules(pkg('MIT'), []), []);
  assert.deepEqual(rules(pkg('MPL-2.0', false)), []);
  assert.deepEqual(rules(pkg('MPL-2.0', false), []), ['licence-refused']);
  assert.deepEqual(rules(pkg(null, false), []), ['licence-missing']);
  assert.deepEqual(rules(pkg('MPL-2.0', false), [exception], '2027-01-01'), ['licence-refused']);
  assert.deepEqual(rules(pkg('MPL-2.0', false), [{ ...exception, reason: '' }]), ['licence-refused']);
  assert.deepEqual(rules(pkg('MPL-2.0', false), [{ ...exception, version: '1.0.1' }]), ['licence-refused']);
  assert.deepEqual(
    rules(pkg('MPL-2.0', true)),
    ['licence-refused'],
    'a shipped package never has an exception',
  );
});

test('licences.table: the lock file of this repository is read whole', () => {
  const all = resolvedPackages(ROOT);
  assert.ok(all.length > 50);
  assert.equal(all.find((p) => p.name === 'eslint')?.shipped, false);
});
