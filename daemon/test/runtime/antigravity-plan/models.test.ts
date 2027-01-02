import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelsIn, programName } from '../../../src/runtime/antigravity-plan/models.ts';

const SAID = [
  'Fetching available models...',
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'gemini-4-neon-low\tGemini 4 Neon (Low)',
  'gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)',
  'gemini-plain\tGemini Plain',
  'claude-other-high\tOf Another Maker (High)',
  'gemini-bad\u0000name\tA name with a byte in it',
].join('\r\n');

test('antigravity.models: the levels of a model are one model, and only those of Google are there', () => {
  const all = modelsIn(SAID);
  assert.deepEqual(
    all.map((m) => [m.id, m.name, m.efforts]),
    [
      ['gemini-4-neon', 'Gemini 4 Neon', ['low', 'high']],
      ['gemini-3.8-flash', 'Gemini 3.8 Flash', ['medium']],
      ['gemini-plain', 'Gemini Plain', []],
    ],
  );
  assert.deepEqual(modelsIn('Error: not signed in\n'), []);
});

test('antigravity.models: the program is asked at the highest level that it has for a model, up to "high"', () => {
  const all = modelsIn(SAID);
  assert.equal(programName('gemini-4-neon', all), 'gemini-4-neon-high');
  assert.equal(programName('gemini-4-neon', all, 'low'), 'gemini-4-neon-low');
  assert.equal(programName('gemini-3.8-flash', all), 'gemini-3.8-flash-medium');
  assert.equal(programName('gemini-plain', all), 'gemini-plain');
  assert.equal(
    programName('gemini-of-tomorrow', all),
    'gemini-of-tomorrow',
    'one that is not listed is asked as it is',
  );
});
