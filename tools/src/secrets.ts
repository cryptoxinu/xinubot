import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolPath } from './fetch-tools.ts';
import { ROOT, type Finding, isMain, report } from './lib.ts';

interface GitleaksFinding {
  RuleID: string;
  File: string;
  StartLine: number;
  Commit: string;
}

/** The scanner obeys this file in the tree it scans, whatever its options say, so the file itself is a finding. */
const IGNORE_FILE = '.gitleaksignore';

/** Runs the scanner with redaction on and keeps only rule, file, line and commit. Its own output is not shown. */
function gitleaks(repo: string, args: readonly string[]): Finding[] {
  if (existsSync(join(repo, IGNORE_FILE))) return [{ rule: 'scanner-ignore-file', file: IGNORE_FILE }];
  const dir = mkdtempSync(join(tmpdir(), 'xinu-secrets-'));
  try {
    const out = join(dir, 'report.json');
    // A configuration of our own keeps one in the scanned tree from changing the rules.
    const config = join(dir, 'config.toml');
    writeFileSync(config, '[extend]\nuseDefault = true\n');
    const run = spawnSync(
      toolPath('gitleaks'),
      [
        ...args,
        ...['--config', config, '--gitleaks-ignore-path', dir, '--ignore-gitleaks-allow'],
        ...['--redact=100', '--no-banner', '--log-level', 'error', '--max-decode-depth', '5'],
        ...['--report-format', 'json', '--report-path', out, '--exit-code', '3'],
      ],
      { cwd: repo, encoding: 'utf8' },
    );
    if (run.status !== 0 && run.status !== 3) throw new Error(`the secret scanner failed with ${run.status}`);
    const found = JSON.parse(readFileSync(out, 'utf8')) as GitleaksFinding[] | null;
    return (found ?? []).map((f) => ({
      rule: f.RuleID,
      file: f.File,
      line: f.StartLine,
      ...(f.Commit === '' ? {} : { commit: f.Commit }),
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Scans what these `git log` arguments select, merges included. */
export function scanSecretsInCommits(repo: string, revs: readonly string[]): Finding[] {
  return gitleaks(repo, ['git', `--log-opts=-m ${revs.join(' ')}`, '.']);
}

export function scanSecretsInTree(repo: string): Finding[] {
  return gitleaks(repo, ['dir', '.']).filter((f) => !/(^|\/)(node_modules|\.cache|\.git)\//.test(f.file));
}

if (isMain(import.meta.url)) {
  const repo = process.argv[2] ?? ROOT;
  report('check:secrets', [...scanSecretsInCommits(repo, ['HEAD']), ...scanSecretsInTree(repo)]);
}
