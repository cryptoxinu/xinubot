import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT, isMain, report, type Finding } from './src/lib.ts';

const BRIEF = 'docs/plan/lanes/L35-mac-app.md';
const EXCEPTIONS = 'apps/shared/parity-exceptions.json';
const HEAD = '| Exception id | What | iPhone | Mac | Why |';

/** One thing that only one of the two apps has. */
interface Row {
  ids: string[];
  what: string;
  iPhone: string;
  mac: string;
  why: string;
}

/** The table of exceptions in the brief of the Mac app. */
function rowsOfBrief(text: string): Row[] {
  const lines = text.split('\n');
  const head = lines.indexOf(HEAD);
  if (head < 0) return [];
  const body = lines.slice(head + 2);
  const end = body.findIndex((line) => !line.startsWith('|'));
  return body.slice(0, end < 0 ? undefined : end).map((line) => {
    const [ids = '', what = '', iPhone = '', mac = '', why = ''] = line
      .slice(1, -1)
      .split('|')
      .map((cell) => cell.trim());
    return { ids: [...ids.matchAll(/`([^`]+)`/g)].map(([, id = '']) => id), what, iPhone, mac, why };
  });
}

function swiftFiles(root: string, folder: string): string[] {
  const at = join(root, folder);
  if (!existsSync(at)) return [];
  return readdirSync(at, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.swift'))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
}

/**
 * Both apps show the one list of `Registrations.swift`. What only one of them has is a row of the brief, copied into the
 * list of exceptions, and neither app registers anything of its own.
 */
export function checkParity(root: string): Finding[] {
  const findings: Finding[] = [];
  const read = (file: string): string | undefined =>
    existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : undefined;

  const wanted = rowsOfBrief(read(BRIEF) ?? '');
  if (wanted.length === 0) findings.push({ rule: 'brief', file: BRIEF, note: 'no table of exceptions' });
  const written = JSON.parse(read(EXCEPTIONS) ?? '[]') as Row[];
  for (let index = 0; index < Math.max(wanted.length, written.length); index++) {
    if (JSON.stringify(wanted[index]) === JSON.stringify(written[index])) continue;
    const note = (wanted[index] ?? written[index])?.ids.join(', ') ?? '';
    findings.push({ rule: 'exception', file: EXCEPTIONS, note: `differs from the brief: ${note}` });
  }

  for (const app of ['apps/ios', 'apps/mac-client']) {
    for (const file of swiftFiles(root, app)) {
      if (/\/(?:UI)?Tests\//.test(file)) continue;
      (read(file) ?? '').split('\n').forEach((text, index) => {
        if (/\bRegistration\b|^\s*\.(?:card|part|surface)\(\w+\.self/.test(text)) {
          findings.push({ rule: 'own-registration', file, line: index + 1 });
        }
      });
    }
  }
  return findings;
}

if (isMain(import.meta.url)) report('check:parity', checkParity(process.argv[2] ?? ROOT));
