import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { type Finding, ROOT, isMain, report } from './lib.ts';

/** Every hosted runner a job may use. A label that is not here, `self-hosted` among them, is refused. */
const HOSTED = ['ubuntu-24.04', 'xcode-27'];
const FORBIDDEN_TRIGGERS = ['pull_request_target', 'workflow_run'];
/** Which environment each workflow with secrets belongs to, and what a job must require of the ref. */
const SECRET_WORKFLOWS: Readonly<Record<string, { environment: string; ref?: string }>> = {
  'live.yml': { environment: 'live' },
  'testflight.yml': { environment: 'testflight', ref: "github.ref == 'refs/heads/main'" },
  'release-mac.yml': { environment: 'release', ref: "startsWith(github.ref, 'refs/tags/mac-v')" },
};

/** An action or workflow of this repository, inside the folder that this check covers. */
const LOCAL = /^\.\/\.github\/(?!.*\.\.)[\w./-]+$/;

type Map_ = Record<string, unknown>;
const isMap = (v: unknown): v is Map_ => typeof v === 'object' && v !== null && !Array.isArray(v);
const map = (v: unknown): Map_ => (isMap(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : v === undefined ? [] : [v]);
const text = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v ?? ''));

function triggers(on: unknown): Map_ {
  if (isMap(on)) return on;
  return Object.fromEntries(list(on).map((t) => [text(t).replaceAll('"', ''), null]));
}

/** The names of secrets in expressions. `secrets` without a plain name, such as `secrets[x]`, counts as `*`. */
function secretsIn(value: unknown): string[] {
  const names: string[] = [];
  for (const [, expression = ''] of text(value).matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    for (const m of expression.matchAll(/(?<![\w.])secrets(?:\s*\.\s*([A-Za-z_]\w*))?/gi))
      names.push(m[1] ?? '*');
  }
  return names;
}

const writes = (permissions: unknown): boolean =>
  permissions === 'write-all' || (isMap(permissions) && Object.values(permissions).includes('write'));

/** At most one nightly run, and one weekly run whose job `directory_probe` names it in its condition. */
function schedulesAllowed(schedule: unknown, jobs: Map_): boolean {
  const crons = list(schedule).map((s) => text(map(s)['cron']));
  const nightly = crons.filter((c) => /^\d+ \d+ \* \* \*$/.test(c));
  const weekly = crons.filter((c) => /^\d+ \d+ \* \* [0-6]$/.test(c));
  const probed = text(map(jobs['directory_probe'])['if']);
  return (
    nightly.length <= 1 &&
    weekly.length <= 1 &&
    nightly.length + weekly.length === crons.length &&
    weekly.every((c) => probed.includes(`github.event.schedule == '${c}'`))
  );
}

/** Rules 10 to 14 of lane L00 for one workflow or composite action. */
export function checkWorkflow(file: string, source: string): Finding[] {
  const found: Finding[] = [];
  const add = (rule: string, note?: string): void => {
    found.push({ rule, file, ...(note === undefined ? {} : { note }) });
  };
  let doc: unknown;
  try {
    doc = parse(source, { merge: true });
  } catch {
    doc = null;
  }
  if (!isMap(doc)) return [{ rule: 'unreadable', file }];

  // Read from the text: the version stands in a comment, which the parser drops.
  for (const [i, line] of source.split('\n').entries()) {
    const m = /^\s*(?:-\s*)?["']?uses["']?\s*:\s*(.*)$/.exec(line);
    if (m === null) continue;
    const pinned = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/.test((m[1] ?? '').trim());
    const local = LOCAL.test((m[1] ?? '').trim());
    if (!pinned && !local) found.push({ rule: 'action-not-pinned', file, line: i + 1 });
  }

  const action = isMap(doc['runs']);
  const jobs = action ? { action: { steps: map(doc['runs'])['steps'] } } : map(doc['jobs']);
  const steps = Object.values(jobs).flatMap((j) => list(map(j)['steps']).map(map));
  // The same from the parsed form, so that no way of writing `uses` escapes the look at the text.
  const uses = [...steps.map((s) => s['uses']), ...Object.values(jobs).map((j) => map(j)['uses'])];
  for (const u of uses.filter((x) => x !== undefined)) {
    if (!/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(text(u)) && !LOCAL.test(text(u))) add('action-not-pinned');
  }
  for (const s of steps) {
    // Stricter than naming the untrusted fields: an input or a variable can carry one of them too.
    if (text(s['run']).includes('${{')) add('expression-in-script');
    if (/^actions\/checkout@/.test(text(s['uses'])) && map(s['with'])['persist-credentials'] !== false) {
      add('checkout-keeps-credentials');
    }
  }
  if (action) {
    if (secretsIn(doc).length > 0) add('secret-not-allowed', 'composite action');
    return found;
  }

  const name = basename(file);
  const on = triggers(doc['on']);
  for (const t of FORBIDDEN_TRIGGERS) if (t in on) add('forbidden-trigger', t);
  if ('schedule' in on && (name !== 'evals.yml' || !schedulesAllowed(on['schedule'], jobs)))
    add('schedule-not-allowed');
  if (JSON.stringify(doc['permissions']) !== JSON.stringify({ contents: 'read' }))
    add('permissions-not-read-only');
  if (secretsIn({ ...doc, jobs: null }).length > 0) add('secret-not-allowed', 'outside a job');

  const secretRule = SECRET_WORKFLOWS[name];
  const manualOnly = Object.keys(on).join() === 'workflow_dispatch';
  for (const [id, raw] of Object.entries(jobs)) {
    const job = map(raw);
    const secrets = secretsIn(job);
    const environment = isMap(job['environment']) ? job['environment']['name'] : job['environment'];
    const labels = isMap(job['runs-on'])
      ? [job['runs-on']['group'] === undefined ? job['runs-on']['labels'] : 'group']
      : list(job['runs-on']);
    const reusable = job['uses'] !== undefined;
    if (!reusable && (labels.length === 0 || labels.flat().some((l) => !HOSTED.includes(text(l))))) {
      add('runner-not-hosted', id);
    }
    if (reusable && job['secrets'] !== undefined) add('secret-not-allowed', id);
    if (name === 'evals.yml') {
      if (environment !== undefined || secrets.length > 0 || writes(job['permissions'])) {
        add('evals-with-rights', id);
      }
    } else if (name === 'ci.yml' && id === 'guard') {
      if (secrets.some((s) => s !== 'XINU_SENTINEL') || environment !== undefined)
        add('secret-not-allowed', id);
    } else if (secrets.length > 0 || environment !== undefined) {
      const right =
        secretRule !== undefined &&
        manualOnly &&
        environment === secretRule.environment &&
        (secretRule.ref === undefined || job['if'] === secretRule.ref);
      if (!right) add('secret-not-allowed', id);
    }
    if (secretRule !== undefined) {
      const cached = list(job['steps']).some(
        (s) => /^actions\/cache/.test(text(map(s)['uses'])) || map(map(s)['with'])['cache'] !== undefined,
      );
      if (cached) add('cache-in-release', id);
    }
  }
  return found;
}

export function checkAll(root: string): Finding[] {
  const files = readdirSync(join(root, '.github'), { recursive: true, encoding: 'utf8' })
    .filter((f) => /^workflows\/[^/]+\.ya?ml$|(^|\/)action\.ya?ml$/.test(f))
    .map((f) => join('.github', f));
  if (!files.some((f) => f.startsWith('.github/workflows/'))) throw new Error('no workflows found');
  return files.sort().flatMap((f) => checkWorkflow(f, readFileSync(join(root, f), 'utf8')));
}

if (isMain(import.meta.url)) report('check:workflows', checkAll(process.argv[2] ?? ROOT));
