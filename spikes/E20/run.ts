// Runs the pass list of E20 over the fixtures and writes the raw figures.
//
//   E20_WORK=<folder> E20_PACKAGES=<folder with node_modules/formualizer> node run.ts [formualizer] [partial] [patch]
//
// Every edit runs in a process of its own. `/usr/bin/time -l` measures it from outside.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Case } from '../../daemon/test/fixtures/workbooks/edits.ts';

const work = process.env['E20_WORK']!;
const fixtures = join(work, 'fixtures');
const scratch = join(work, 'out');
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const candidates = process.argv.slice(2);
const only = process.env['E20_ONLY'];
const cases = (JSON.parse(readFileSync(join(fixtures, 'cases.json'), 'utf8')) as Case[]).filter(
  (c) => only === undefined || (c.group === 'big') === (only === 'big'),
);
mkdirSync(scratch, { recursive: true });

export interface Measured {
  seconds: number;
  processorSeconds: number;
  peakMB: number;
}
interface Row extends Partial<Measured> {
  candidate: string;
  file: string;
  edit: string;
  group: string;
  result: string;
  why?: string;
  untouched: boolean;
  check?: Record<string, unknown>;
  undo?: boolean;
  bytesBefore: number;
  bytesAfter?: number;
}

function edit(candidate: string, c: Case): Row {
  const input = join(fixtures, c.file);
  const output = join(scratch, `${candidate}-${c.edit.replace(/\W+/g, '-')}-${c.file}`);
  rmSync(output, { force: true });
  const before = digest(input);
  const program = candidate === 'patch' ? 'patch.ts' : 'formualizer.ts';
  const ran = spawnSync(
    '/usr/bin/time',
    ['-l', process.execPath, '--no-warnings', join(import.meta.dirname, program), input, output, JSON.stringify(c.changes), candidate],
    { encoding: 'utf8', timeout: 180_000, maxBuffer: 256 * 1024 * 1024 },
  );
  const [, real, user, sys] = /([\d.]+) real\s+([\d.]+) user\s+([\d.]+) sys/.exec(ran.stderr) ?? [];
  const row: Row = {
    candidate,
    file: c.file,
    edit: c.edit,
    group: c.group,
    result: '',
    untouched: digest(input) === before,
    seconds: Number(real),
    processorSeconds: Number((Number(user) + Number(sys)).toFixed(2)),
    peakMB: Math.round(Number(/(\d+)\s+maximum resident set size/.exec(ran.stderr)?.[1]) / 1024 / 1024),
    bytesBefore: readFileSync(input).length,
  };
  const line = ran.stdout.trim().split('\n').at(-1) ?? '';
  if (ran.status !== 0 || !line.startsWith('{')) return { ...row, result: 'crashed', why: ran.stderr.slice(0, 300) };
  const said = JSON.parse(line) as { ok: boolean; why?: string; manifest?: unknown[] };
  if (!said.ok) return { ...row, result: existsSync(output) ? 'refused, but wrote' : 'refused', why: said.why! };
  const file = join(scratch, `${candidate}-case.json`);
  writeFileSync(file, JSON.stringify({ ...c, manifest: said.manifest }));
  const checked = spawnSync('python3', ['-I', join(import.meta.dirname, 'check.py'), input, output, file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (checked.status !== 0) return { ...row, result: 'not checked', why: checked.stderr.slice(-300) };
  const check = JSON.parse(checked.stdout) as Record<string, unknown>;
  // Undo: the edit is published over the file, then the version before is published again.
  const live = join(scratch, `${candidate}-live`);
  copyFileSync(input, live);
  copyFileSync(live, `${live}.before`);
  copyFileSync(output, `${live}.new`);
  renameSync(`${live}.new`, live);
  const swapped = digest(live) === digest(output);
  renameSync(`${live}.before`, live);
  const clean = check['unexplainedCount'] === 0 && check['wrongCount'] === 0 && check['partsEqual'] === true && check['readBack'] === true;
  const done = { ...row, result: clean ? 'clean' : 'not clean', check, undo: swapped && digest(live) === before, bytesAfter: readFileSync(output).length };
  rmSync(live);
  if (process.env['E20_KEEP'] === undefined) rmSync(output);
  return done;
}

const rows: Row[] = [];
for (const candidate of candidates) {
  for (const c of cases) {
    const row = edit(candidate, c);
    const passes = c.refuse === undefined ? row.result === 'clean' : row.result === 'refused';
    rows.push(row);
    const k = row.check;
    console.log(
      `${candidate.padEnd(11)} ${passes ? 'ok  ' : 'FAIL'} ${c.file} [${c.edit}] ${row.result}${row.why === undefined ? '' : `: ${row.why.slice(0, 140)}`}` +
        (k === undefined ? '' : ` unexplained=${k['unexplainedBytes']} wrong=${k['wrongCount']} written=${k['written']} removed=${k['removed']}${passes ? '' : ` ${JSON.stringify([k['unexplained'], k['wrong'], k['notes']]).slice(0, 420)}`}`) +
        (c.group === 'big' ? ` ${row.seconds}s cpu=${row.processorSeconds}s peak=${row.peakMB}MB` : ''),
    );
  }
}
writeFileSync(join(work, `rows-${candidates.join('-')}${only === undefined ? '' : `-${only}`}.json`), JSON.stringify(rows, null, 1));
