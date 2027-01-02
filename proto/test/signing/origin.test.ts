import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { faultOf, originOf } from '../../src/origin.ts';

type Case = { typed: string; origin?: string; fault?: string };
const cases = JSON.parse(
  readFileSync(new URL('../../vectors/origins-v1.json', import.meta.url), 'utf8'),
) as Case[];

test('origins: each address is read as the table says, and what is kept reads as itself', () => {
  for (const { typed, ...want } of cases) assert.deepEqual(originOf(typed), want, typed);
  for (const { origin } of cases)
    if (origin !== undefined) {
      assert.equal(faultOf(origin), null, origin);
      assert.deepEqual(originOf(origin), { origin });
    }
});

test('origins: only the one way of writing it is an origin', () => {
  for (const other of [
    ...[
      'https://SHOP.example',
      'https://shop.example/',
      'https://shop.example:443',
      'http://printer.example.local:80',
    ],
    ...[
      'https://bücher.example',
      'https://b%c3%bccher.example',
      'shop.example',
      'https://shop.example\n',
      '',
    ],
  ])
    assert.equal(faultOf(other), 'no_site', other);
  assert.equal(faultOf('http://shop.example'), 'not_protected');
});
