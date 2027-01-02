// `pnpm evals:log-check`: every row of the optimisation log says what was tried and what it did.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Finding, ROOT, isMain, report } from '../../tools/src/lib.ts';
import { budgetOf } from './metrics.ts';

export const LOG = 'docs/plan/optimisation-log.md';
const COLUMNS = ['Date', 'Hypothesis', 'Change', 'Before', 'After', 'Kept'];
/** Results of the owner's own computer and of a style review stand there without a number. */
const RESULT = /^(\S+) (pass|fail) \(([0-9a-f]{7,40})\)$/;
const NUMBER = /^(\S+) (-?\d+(?:\.\d+)?) (\S+) \(([0-9a-f]{7,40})\)$/;
const STYLE = /^style\.[a-z0-9_.]+$/;

export function checkLog(text: string, exists: (commit: string) => boolean): Finding[] {
  const found: Finding[] = [];
  const lines = text.split('\n');
  const cells = (line: string): string[] =>
    line
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim());
  const head = lines.findIndex((l) => l.startsWith('|') && cells(l).join() === COLUMNS.join());
  const wrong = (at: number, note: string): void =>
    void found.push({ rule: 'log', file: LOG, line: at + 1, note });
  if (head < 0) {
    wrong(0, `the table has the columns ${COLUMNS.join(', ')}`);
    return found;
  }
  for (const [i, line] of lines.entries()) {
    if (i <= head + 1 || !line.startsWith('|')) continue;
    const row = cells(line);
    if (row.length !== COLUMNS.length || row.some((c) => c === '')) {
      wrong(i, 'a field is missing');
      continue;
    }
    const [date = '', , change = '', before = '', after = '', kept = ''] = row;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) wrong(i, 'the date is not one');
    if (!/#\d+/.test(change)) wrong(i, 'the change names no pull request');
    if (kept !== 'yes' && kept !== 'no') wrong(i, 'kept is yes or no');
    const ids = [before, after].map((side) => {
      const [, id = '', , unit, commit = ''] = NUMBER.exec(side) ?? [];
      const [, plain = '', , at = ''] = RESULT.exec(side) ?? [];
      const [name, of] = id === '' ? [plain, at] : [id, commit];
      if (name === '') {
        wrong(i, 'before and after are "<id> <value> <unit> (<commit>)", or pass or fail');
        return null;
      }
      const budget = budgetOf(name);
      const isPlain = id === '';
      if (budget === undefined && !(isPlain && STYLE.test(name))) wrong(i, `no metric has the id ${name}`);
      else if (!isPlain && budget?.place === 'host') wrong(i, 'a result of the host is pass or fail alone');
      else if (!isPlain && budget?.unit !== unit) wrong(i, `${name} is not in ${unit}`);
      if (!exists(of)) wrong(i, 'the commit does not exist');
      return name;
    });
    if (ids[0] !== ids[1]) wrong(i, 'before and after are about two metrics');
  }
  return found;
}

if (isMain(import.meta.url)) {
  const exists = (commit: string): boolean =>
    spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: ROOT }).status === 0;
  report('evals:log-check', checkLog(readFileSync(join(ROOT, LOG), 'utf8'), exists));
}
