import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { usualParts } from '../../src/reminders/dayparts.ts';

const PAGE = '../../../apps/shared/Packages/XinuFeatures/Sources/You/DayHours.swift';

test('reminders.day_hours: the app shows the same usual hours as the Mac uses', () => {
  const page = readFileSync(join(import.meta.dirname, PAGE), 'utf8');
  const { morning, evening } = usualParts().times;
  assert.match(page, new RegExp(`case \\.morning: "${morning}"\\n\\s+case \\.evening: "${evening}"`));
});
