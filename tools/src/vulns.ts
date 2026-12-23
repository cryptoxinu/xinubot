import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Exception, ROOT, type Finding, hasException, isMain, report, today } from './lib.ts';

interface Audit {
  advisories?: Record<
    string,
    { module_name: string; severity: string; title?: string; findings: { version: string }[] }
  >;
  error?: unknown;
}

/** High and critical advisories of shipped packages without a live exception. */
export function checkAudit(output: string, exceptions: readonly Exception[], day: string): Finding[] {
  const audit = JSON.parse(output) as Audit;
  // An answer without the list is a failed audit, and a failed audit is not a clean one.
  if (audit.advisories === undefined) throw new Error('the audit gave no list of advisories');
  return Object.entries(audit.advisories)
    .filter(([, a]) => a.severity === 'high' || a.severity === 'critical')
    .flatMap(([id, a]) =>
      a.findings
        .filter((f) => !hasException(exceptions, a.module_name, f.version, day))
        .map((f) => ({
          rule: `vulnerability-${a.severity}`,
          file: `${a.module_name}@${f.version}`,
          note: id,
        })),
    );
}

if (isMain(import.meta.url)) {
  const exceptions = JSON.parse(
    readFileSync(join(ROOT, 'tools/vuln-exceptions.json'), 'utf8'),
  ) as Exception[];
  const run = spawnSync('pnpm', ['audit', '--prod', '--json'], { cwd: ROOT, encoding: 'utf8' });
  report('check:vulns', checkAudit(run.stdout, exceptions, today()));
}
