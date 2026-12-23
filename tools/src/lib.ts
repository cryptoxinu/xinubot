import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(import.meta.dirname, '..', '..');

/** True when the module at `url` is the program that was started. */
export function isMain(url: string): boolean {
  const started = process.argv[1];
  return started !== undefined && realpathSync(started) === realpathSync(fileURLToPath(url));
}

/** What a check found: a rule and a place, and never the text that matched. */
export interface Finding {
  rule: string;
  file: string;
  line?: number;
  commit?: string;
  note?: string;
}

export function formatFinding(f: Finding): string {
  const at = f.line === undefined ? f.file : `${f.file}:${f.line}`;
  const commit = f.commit === undefined ? '' : ` commit ${f.commit.slice(0, 12)}`;
  return `${f.rule} ${at}${commit}${f.note === undefined ? '' : ` (${f.note})`}`;
}

/** Prints the findings of a check and sets the exit code. */
export function report(check: string, findings: readonly Finding[]): void {
  for (const f of findings) console.error(formatFinding(f));
  if (findings.length > 0) {
    console.error(`${check}: ${findings.length} finding(s)`);
    process.exitCode = 1;
  } else {
    console.log(`${check}: clean`);
  }
}

export interface Exception {
  package: string;
  version: string;
  reason: string;
  expires: string;
}

/** An exception counts only for its own package and version, with a reason, and until its end date. */
export function hasException(
  list: readonly Exception[],
  pkg: string,
  version: string,
  today: string,
): boolean {
  return list.some(
    (e) =>
      e.package === pkg &&
      e.version === version &&
      e.reason.trim() !== '' &&
      /^\d{4}-\d{2}-\d{2}$/.test(e.expires) &&
      e.expires >= today,
  );
}

export const today = (): string => new Date().toISOString().slice(0, 10);
