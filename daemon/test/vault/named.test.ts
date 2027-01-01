import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namedAs } from '../../src/vault/named.ts';

const stands = (title: string, text: string, value = '4471'): boolean => {
  const start = text.indexOf(value);
  assert.ok(start >= 0, text);
  return namedAs(title)(text, { start, end: start + value.length });
};

test('named: a number stands as the secret also before the name of what it opens (LC-40)', () => {
  for (const text of [
    '4471 for the shed',
    'it was 4471 for the old shed, i think',
    'try "4471" for the shed',
    '4471 opens the shed',
    '4471 is the shed code',
    'the shed code is 4471',
  ])
    assert.ok(stands('Shed', text), text);
});

test('named: what is paid, counted or of something else stays where it is', () => {
  for (const text of [
    'we paid 4471 for the shed',
    'the bill was 4471 for the shed',
    'they want $4471 for the shed',
    'we need 4471 bolts for the shed',
    '4471 for the cellar',
    '4471/2 for the shed',
    'it was 4471. For the shed we need paint',
    '4471 steps today, and then paint for the shed',
  ])
    assert.ok(!stands('Shed', text), text);
  // An ordinary word before a name says too little: "sunshine for the shed" is about the weather.
  assert.ok(!stands('Shed', 'a lot of sunshine for the shed', 'sunshine'));
});
