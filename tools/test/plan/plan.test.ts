import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git } from '../../src/git.ts';
import { ROOT } from '../../src/lib.ts';
import { checkProseIn, checkTracker, plannedIds } from '../../src/plan.ts';
import { scratchDir } from '../helpers.ts';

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
  assert.ok(ids.includes('L09a') && !ids.includes('L09') && ids.includes('E1') && ids.includes('L38b'));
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
  const header = /^\| Id \|.*\n\|[-|]+\n/m;
  for (const broken of [
    progress.replace('| Branch | Resume commit |', '| Branch | Commit |'),
    progress.replace(header, ''),
  ]) {
    assert.notEqual(broken, progress);
    assert.ok(rules(broken).includes('tracker-header'));
  }
  const twice = progress.replace('## Phase 1:', '## Phase 0: again\n\n## Phase 1:');
  assert.ok(rules(twice).includes('tracker-phases'));
  const trailing = progress.replace('## Phase 1:', `${header.exec(progress)?.[0]}\n## Phase 1:`);
  assert.deepEqual(rules(trailing), ['tracker-header']);
  assert.deepEqual(rules(progress.replace(/^\| 6 \|.*\n/m, '')), ['tracker-gates']);
  const noBrief = briefs.filter((b) => !b.startsWith('L24-'));
  assert.deepEqual(
    checkTracker(progress, buildPlan, noBrief).map((f) => f.rule),
    ['brief-missing'],
  );
});

test('plan.prose: no long dash in any file of the plan', (t) => {
  assert.deepEqual(checkProseIn(PLAN), []);
  const dir = scratchDir(t);
  mkdirSync(join(dir, 'spike-results'));
  for (const dash of ['\u2013', '\u2014']) {
    for (const file of ['a.md', 'spike-results/E1.md', 'spike-results/NOTES']) {
      writeFileSync(join(dir, file), `a\nb ${dash} c`);
      assert.deepEqual(checkProseIn(dir), [{ rule: 'dash', file, line: 2 }]);
      rmSync(join(dir, file));
    }
  }
});

test('plan.build_folder_ignored: the live tracker can never be committed by accident', () => {
  assert.equal(git(ROOT, ['check-ignore', 'docs/build/PROGRESS.md']).trim(), 'docs/build/PROGRESS.md');
  assert.equal(git(ROOT, ['ls-files', 'docs/build', 'docs/research', 'STATE.md']), '');
});
