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
  let phase = false;
  for (const [i, line] of lines.entries()) {
    if (/^## /.test(line)) phase = /^## Phase \d+:/.test(line);
    if (!phase || !line.startsWith('|') || /^\|[\s|:-]+\|$/.test(line)) continue;
    const row = cells(line);
    if (!/^[EL]\d+[a-z]?$/.test(row[0] ?? '')) {
      if (row.join('|') !== PROGRESS_HEADER.join('|'))
        add('tracker-header', i + 1, 'not the header of the brief');
      continue;
    }
    const [id = '', , status = '', session, , resume, blocking] = row;
    if (row.length !== PROGRESS_HEADER.length) add('tracker-cells', i + 1, id);
    if (rows.has(id)) add('tracker-twice', i + 1, id);
    rows.set(id, i + 1);
    if (!STATUSES.includes(status)) add('tracker-status', i + 1, id);
    if ([session, resume, blocking].some((c) => c !== '')) add('tracker-private-cell', i + 1, id);
  }
  const tables = lines.filter(
    (l, i) => /^## Phase \d+:/.test(l) && lines.slice(i).some((x) => x.startsWith('| Id |')),
  );
  if (tables.length !== 7) add('tracker-phases', 1, 'not seven phase tables');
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

/** Em and en dashes are not used in the plan. */
export function checkProse(text: string, file: string): Finding[] {
  return text
    .split('\n')
    .flatMap((l, i) => (/[\u2013\u2014]/.test(l) ? [{ rule: 'dash', file, line: i + 1 }] : []));
}
