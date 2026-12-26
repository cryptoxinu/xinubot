import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { git } from './git.ts';
import type { Finding } from './lib.ts';

export const PROGRESS_HEADER = [
  ...[
    'Id',
    'Name',
    'Status',
    'Session',
    'Branch',
    'Resume commit',
    'Blocking reason',
    'Gate evidence',
    'Audit',
  ],
  ...['Pull request', 'Next step or note'],
];
const STATUSES = ['todo', 'open', 'in_audit', 'changes_requested', 'done', 'blocked', 'dropped'];

const cells = (line: string): string[] =>
  line
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

function section(text: string, from: RegExp, to: RegExp): string {
  const start = text.search(from);
  if (start < 0) return '';
  const rest = text.slice(start + 1);
  const end = rest.search(to);
  return end < 0 ? rest : rest.slice(0, end);
}

/** The ids of the spikes (section 5) and of the lanes and slices (section 6) of the build plan. */
export function plannedIds(buildPlan: string): string[] {
  const rows = (text: string, id: RegExp): string[] =>
    text.split('\n').flatMap((l) => (l.startsWith('|') ? (id.exec(cells(l)[0] ?? '')?.slice(1) ?? []) : []));
  return [
    // A spike of a later phase says so after its id.
    ...rows(section(buildPlan, /^## 5\. /m, /^## /m), /^(E\d+)(?: \(.*\))?$/),
    ...rows(section(buildPlan, /^## 6\. /m, /^### Who owns what/m), /^(L\d\d[a-z]?)$/),
  ];
}

/** The rule for the public tracker: one row for each planned id, known statuses, and no private cell filled in. */
export function checkTracker(progress: string, buildPlan: string, briefs: readonly string[]): Finding[] {
  const file = 'docs/plan/PROGRESS.md';
  const found: Finding[] = [];
  const add = (rule: string, line: number, note: string): number => found.push({ rule, file, line, note });
  const lines = progress.split('\n');
  const rows = new Map<string, number>();
  let phase = '';
  let headers = 0;
  const phases: string[] = [];
  const closePhase = (line: number): void => {
    if (phase !== '' && headers !== 1) add('tracker-header', line, `${phase} needs one header of the brief`);
  };
  for (const [i, line] of lines.entries()) {
    if (line.startsWith('## ')) {
      closePhase(i);
      phase = /^## (Phase \d+):/.exec(line)?.[1] ?? '';
      headers = 0;
      if (phase !== '') phases.push(phase);
    }
    if (phase === '' || !line.startsWith('|') || /^\|[\s|:-]+\|$/.test(line)) continue;
    const row = cells(line);
    if (row.join('|') === PROGRESS_HEADER.join('|')) {
      headers += 1;
      continue;
    }
    const [id = '', , status = '', session, , resume, blocking] = row;
    if (headers === 0) add('tracker-header', i + 1, `${phase} has a row before its header`);
    if (row.length !== PROGRESS_HEADER.length) add('tracker-cells', i + 1, id);
    if (rows.has(id)) add('tracker-twice', i + 1, id);
    rows.set(id, i + 1);
    if (!STATUSES.includes(status)) add('tracker-status', i + 1, id);
    if ([session, resume, blocking].some((c) => c !== '')) add('tracker-private-cell', i + 1, id);
  }
  closePhase(lines.length);
  if (phases.join() !== [0, 1, 2, 3, 4, 5, 6].map((n) => `Phase ${n}`).join()) {
    add('tracker-phases', 1, 'the phases 0 to 6, each once and in order');
  }
  const planned = plannedIds(buildPlan);
  for (const id of planned) {
    if (!rows.has(id)) add('tracker-missing', 1, id);
    if (!briefs.some((b) => b.startsWith(`${id.replace(/[a-z]$/, '')}-`))) add('brief-missing', 1, id);
  }
  for (const [id, line] of rows) if (!planned.includes(id)) add('tracker-unknown', line, id);
  const gates = section(progress, /^## Phase gates/m, /^## /m)
    .split('\n')
    .map((l) => cells(l)[0] ?? '')
    .filter((c) => /^\d+$/.test(c));
  if (gates.join() !== '0,1,2,3,4,5,6') add('tracker-gates', 1, 'the gate table needs phases 0 to 6');
  return found;
}

function checkProse(text: string, file: string): Finding[] {
  return text
    .split('\n')
    .flatMap((l, i) => (/[\u2013\u2014]/.test(l) ? [{ rule: 'dash', file, line: i + 1 }] : []));
}

/** Em and en dashes are not used in the plan: every file under the folder, whatever its name. */
export function checkProseIn(dir: string): Finding[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .flatMap((f) => checkProse(readFileSync(f, 'utf8'), relative(dir, f)));
}

const RULINGS = 'docs/plan/08-rulings.md';

/**
 * Every ruling that a tracked file names has its entry in the rulings. The tests of the tools are left out, since they
 * make numbers up, and so is a range that a line says stays free.
 */
export function checkRulings(root: string): Finding[] {
  const entries = readFileSync(join(root, RULINGS), 'utf8').matchAll(/^\*\*R-(\d{3})\. /gm);
  const written = new Set([...entries].map(([, number]) => number));
  const lines = git(root, ['grep', '-nzIE', 'R-[0-9]{3}', '--', '.', ':!tools/test']).split('\n');
  return lines.flatMap((row) => {
    const [file = '', line, text = ''] = row.split('\0');
    const named = text.replace(/\bR-\d{3} to R-\d{3} stay free\b/g, '').matchAll(/\bR-(\d{3})\b/g);
    const missing = new Set([...named].flatMap(([, n = '']) => (written.has(n) ? [] : [n])));
    return [...missing].map((n) => ({ rule: 'ruling-missing', file, line: Number(line), note: `R-${n}` }));
  });
}
