import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git } from '../../src/git.ts';
import { ROOT } from '../../src/lib.ts';
import { checkProse, checkTracker, plannedIds } from '../../src/plan.ts';

const PLAN = join(ROOT, 'docs/plan');
const read = (name: string): string => readFileSync(join(PLAN, name), 'utf8');
const progress = read('PROGRESS.md');
const buildPlan = read('05-build-plan.md');
const briefs = readdirSync(join(PLAN, 'lanes'));
const rules = (text: string): string[] => checkTracker(text, buildPlan, briefs).map((f) => f.rule);

/** The tracker with one cell of the row of `id` changed. */
function withCell(id: string, cell: number, value: string): string {
  return progress
    .split('\n')
    .map((l) => {
      if (!l.startsWith(`| ${id} |`)) return l;
      const cells = l.split('|');
      cells[cell + 1] = ` ${value} `;
      return cells.join('|');
    })
    .join('\n');
}

test('plan.tracker: the real files agree', () => {
  assert.deepEqual(checkTracker(progress, buildPlan, briefs), []);
  const ids = plannedIds(buildPlan);
  assert.ok(ids.includes('L09a') && !ids.includes('L09') && ids.includes('E1') && ids.includes('L38'));
});

test('plan.tracker: each fault fails', () => {
  assert.notEqual(withCell('L09a', 2, 'finished'), progress);
  const without = progress.replace(/^\| L09a \|.*\n/m, '');
  assert.deepEqual(rules(without), ['tracker-missing']);
  assert.deepEqual(rules(withCell('L09a', 2, 'finished')), ['tracker-status']);
  assert.deepEqual(rules(withCell('L09a', 3, 'build-01')), ['tracker-private-cell']);
  assert.deepEqual(rules(withCell('L09a', 5, 'abc1234')), ['tracker-private-cell']);
  assert.deepEqual(rules(withCell('L09a', 6, 'waits')), ['tracker-private-cell']);
  assert.deepEqual(rules(withCell('L09a', 0, 'L09')).sort(), ['tracker-missing', 'tracker-unknown']);
  assert.deepEqual(rules(withCell('L09a', 0, 'L09b')).sort(), ['tracker-missing', 'tracker-twice']);
  assert.deepEqual(rules(progress.replace('| Branch | Resume commit |', '| Branch | Commit |')), [
    'tracker-header',
  ]);
  assert.deepEqual(rules(progress.replace(/^\| 6 \|.*\n/m, '')), ['tracker-gates']);
  const noBrief = briefs.filter((b) => !b.startsWith('L38-'));
  assert.deepEqual(
    checkTracker(progress, buildPlan, noBrief).map((f) => f.rule),
    ['brief-missing'],
  );
});

test('plan.prose: no long dash in any file of the plan', () => {
  const files = readdirSync(PLAN, { recursive: true, encoding: 'utf8' }).filter((f) => /\.\w+$/.test(f));
  assert.deepEqual(
    files.flatMap((f) => checkProse(read(f), f)),
    [],
  );
  for (const dash of ['\u2013', '\u2014']) {
    const file = 'spike-results/E1.md';
    assert.deepEqual(checkProse(`a\nb ${dash} c`, file), [{ rule: 'dash', file, line: 2 }]);
  }
});

test('plan.build_folder_ignored: the live tracker can never be committed by accident', () => {
  assert.equal(git(ROOT, ['check-ignore', 'docs/build/PROGRESS.md']).trim(), 'docs/build/PROGRESS.md');
  assert.equal(git(ROOT, ['ls-files', 'docs/build', 'docs/research', 'STATE.md']), '');
});
