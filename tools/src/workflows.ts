import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { type Finding, ROOT, isMain, report } from './lib.ts';

/** Every hosted runner a job may use. A label that is not here, `self-hosted` among them, is refused. */
const HOSTED = ['ubuntu-24.04', 'macos-26', 'xcode-27'];
/** Five of these run at once, for every repository of the account together. */
const MACS = ['macos-26', 'xcode-27'];
/** The end of the condition of a job on a Mac that a pull request starts, and what has to start its workflow. */
const NO_DRAFT = 'github.event.pull_request.draft != true';
const READY_TYPES = ['opened', 'synchronize', 'reopened', 'ready_for_review'];
/** The checks that the rules of `main` ask for, by name. */
const REQUIRED = ['ci', 'mac'];
/**
 * What may start a workflow. Any other event, a comment, an issue or `pull_request_target` among them, runs with the
 * rights and the cache of `main` when somebody from outside wants it.
 */
const TRIGGERS = ['push', 'pull_request', 'workflow_dispatch', 'schedule', 'workflow_call'];
const ON_TAG = "startsWith(github.ref, 'refs/tags/mac-v')";
/**
 * Which environment each workflow with an approval belongs to, and what a job must require of the ref. `isBare`: the
 * environment only waits for the owner's word, so no job of the workflow may name a secret.
 */
const SECRET_WORKFLOWS: Readonly<Record<string, { environment: string; ref: string; isBare?: boolean }>> = {
  'live.yml': { environment: 'live', ref: "github.ref == 'refs/heads/main'" },
  'testflight.yml': { environment: 'testflight', ref: "github.ref == 'refs/heads/main'" },
  'release-mac.yml': { environment: 'release', ref: ON_TAG },
  'release-offer.yml': { environment: 'offer', ref: ON_TAG, isBare: true },
};

/**
 * Only temporary job tokens. GitHub requires push access even to list a draft.
 */
const MAY_WRITE: readonly string[] = [
  'release-mac.yml/host_app',
  'release-mac.yml/release_check',
  'release-offer.yml/release_check',
  'testflight.yml/upload',
  'upkeep.yml/write',
];
/** The jobs that keep secrets and private data out of the public repository. They must stay whole. */
const HISTORY_JOBS: Readonly<Record<string, string>> = { 'ci.yml': 'history', 'pushed.yml': 'pushed' };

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
  for (const [, expression = ''] of text(value).matchAll(/\$\{\{((?:'(?:[^']|'')*'|[^'])*?)\}\}/g)) {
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

/** The look at what ages runs on one day of each month. */
const isMonthly = (schedule: unknown): boolean =>
  /^\d+ \d+ \d+ \* \*$/.test(
    list(schedule)
      .map((s) => text(map(s)['cron']))
      .join('; '),
  );

/** Whether every image in this part of a workflow is named by its digest. */
function imagesPinned(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(imagesPinned);
  if (!isMap(value)) return true;
  return Object.entries(value).every(([key, inner]) => {
    if (key !== 'image' && !(key === 'container' && typeof inner === 'string')) return imagesPinned(inner);
    return /@sha256:[0-9a-f]{64}$/.test(text(inner));
  });
}

const SETUP = './.github/actions/setup';
const HISTORY_RUNS = ['pnpm check:secrets', 'pnpm check:leaks'];
/** They need the whole history as well, and may stand beside them. */
const ALSO_THERE = ['pnpm evals:log-check', 'pnpm check:kept'];
const only = (part: Map_, ...keys: string[]): boolean => Object.keys(part).every((k) => keys.includes(k));

/**
 * The job reads the whole history with both checks, and a failure of either fails it. It has these steps and nothing
 * else: a condition, another shell, folder or ref, a matrix without rows or a job before it could each make it green
 * without a look.
 */
function historyWhole(doc: Map_, job: Map_): boolean {
  const steps = list(job['steps']).map(map);
  const isKnown = (s: Map_): boolean => {
    if (/^actions\/checkout@/i.test(text(s['uses'])))
      return (
        only(s, 'uses', 'with') &&
        only(map(s['with']), 'persist-credentials', 'fetch-depth') &&
        map(s['with'])['fetch-depth'] === 0
      );
    return s['uses'] === SETUP
      ? only(s, 'uses')
      : only(s, 'run') && [...HISTORY_RUNS, ...ALSO_THERE].includes(text(s['run']));
  };
  return (
    doc['defaults'] === undefined &&
    doc['env'] === undefined &&
    only(job, 'runs-on', 'timeout-minutes', 'steps') &&
    steps.every(isKnown) &&
    /^actions\/checkout@/i.test(text(steps[0]?.['uses'])) &&
    HISTORY_RUNS.every((run) => steps.some((s) => s['run'] === run))
  );
}

/** The events that must start each workflow of `HISTORY_JOBS`: every pull request, and every push of a branch or tag. */
function startsWhenNeeded(name: string, source: string): boolean {
  const on = triggers(map(parse(source, { merge: true }))['on']);
  if (name === 'ci.yml') {
    // Every pull request, whatever it touches. Types may be named when nothing that brings commits is left out.
    if (!('pull_request' in on)) return false;
    const { types, ...rest } = map(on['pull_request']);
    if (on['pull_request'] === null) return true;
    return Object.keys(rest).length === 0 && READY_TYPES.every((type) => list(types).includes(type));
  }
  return JSON.stringify(on) === JSON.stringify({ push: { branches: ['**'], tags: ['**'] } });
}

/** The kinds of machine that a job asks for. A group of runners counts as a label that no list has. */
function labelsOf(job: Map_): string[] {
  const on = job['runs-on'];
  const labels = isMap(on) ? (on['group'] === undefined ? on['labels'] : 'group') : on;
  return list(labels).flat().map(text);
}

/**
 * What is wrong with the jobs that a pull request starts and that wait until it is ready. A draft takes no Mac. GitHub
 * counts a skipped check as passed, so one job waits for all others and runs in any case. For a draft it has another
 * name than a check that `main` requires: that one is then missing, and nothing can be merged.
 */
function draftFaults(on: Map_, jobs: Map_): string[] {
  const macs = Object.keys(jobs).filter((id) => labelsOf(map(jobs[id])).some((l) => MACS.includes(l)));
  const waits = Object.values(jobs).some((job) => text(map(job)['if']).includes(NO_DRAFT));
  if (!('pull_request' in on) || (macs.length === 0 && !waits)) return [];
  const faults = macs.filter((id) => {
    const condition = text(map(jobs[id])['if']);
    return !condition.endsWith(NO_DRAFT) || /\|\||\b(always|failure|cancelled)\s*\(/.test(condition);
  });
  const types = list(map(on['pull_request'])['types']);
  if (!READY_TYPES.every((t) => types.includes(t))) faults.push('the types of pull_request');
  const nameOfDraft = (job: unknown): string =>
    /github\.event\.pull_request\.draft == true && '([^']+)'/.exec(text(map(job)['name']))?.[1] ?? 'ci';
  const isEnd = ([id, job]: [string, unknown]): boolean =>
    map(job)['if'] === 'always()' &&
    !REQUIRED.includes(nameOfDraft(job)) &&
    Object.keys(jobs).every((other) => other === id || list(map(job)['needs']).includes(other)) &&
    list(map(job)['steps']).some((s) =>
      text(map(map(s)['env'])['DRAFT']).includes('github.event.pull_request.draft == true'),
    );
  if (!Object.entries(jobs).some(isEnd)) faults.push('no job that tells for all');
  return faults;
}

/** Public runs can transfer unsigned inputs and fingerprints alone. Check parsed steps, including composite actions. */
function privateSteps(name: string, id: string, job: Map_): boolean {
  const where = `${name}/${id}`;
  const files: Record<string, string> = {
    'release-mac.yml/host_app_build': 'host-unsigned.tar\ninstall-kit.tar\ndependencies.json',
    'release-mac.yml/mac_client_build': 'client-unsigned.tar',
    'release-mac.yml/host_app': 'fingerprints',
    'release-offer.yml/offer': 'approved',
    'testflight.yml/project': 'project.tar',
  };
  const hasSigned =
    /XINU_(?:DEVELOPER_ID|DISTRIBUTION)|read-draft\.sh|gh\s+release\s+download|codesign\s+.*--sign|notarytool\s+submit/i.test(
      text(job),
    );
  const sensitive = hasSigned || /^(release-mac|release-offer|testflight)\.yml$/.test(name);
  for (const raw of list(job['steps'])) {
    const s = map(raw);
    const action = text(s['uses'] ?? '');
    const script = [text(s['run']), text(map(s['with'])['script'])].join('\n').replace(/\\\n/g, ' ');
    if (
      hasSigned &&
      action &&
      !/^(?:actions\/(?:checkout|setup-node|download-artifact|attest-build-provenance|upload-artifact)@|\.\/\.github\/actions\/(?:setup|xcode|host-app)$)/i.test(
        action,
      )
    )
      return false;
    if (
      sensitive &&
      /\b(?:curl|wget)\b.*(?:--upload-file|--data-binary|-T\s)|\bgh\s+(?:gist|attestation\s+download)\b|\bgit\s+push\b/.test(
        script,
      )
    )
      return false;
    if (
      /\b(?:security import|notarytool submit|gh release create|node evals\/update\/evidence-(?:asked|mac)|apps\/ios\/Tools\/archive.sh app-store-connect)\b/.test(
        script,
      ) &&
      !script.includes('>/dev/null 2>&1')
    )
      return false;
    const allowed =
      where === 'release-mac.yml/host_app'
        ? script.replace('gh release create "$GITHUB_REF_NAME" --draft --verify-tag ', '')
        : script;
    if (
      /\bgh\s+release\s+(?!download\b|list\b|view\b)|\b(?:createRelease|updateRelease|publishRelease)\b|\/releases\b|--draft(?:=|\s+)false/i.test(
        allowed,
      ) ||
      /(?:gh-release|github-release|release-action|create-release|upload-release|deploy-pages|upload-pages)/i.test(
        action,
      )
    )
      return false;
    if (/upload-artifact/i.test(action)) {
      const path = text(map(s['with'])['path']).trim();
      if (/\.(?:dmg|ipa|app|xcarchive)\b/i.test(path)) return false;
      if (sensitive) {
        const wanted = files[where]
          ?.split('\n')
          .map((f) => '${{ runner.temp }}/' + f)
          .join('\n');
        if (wanted !== path || !/^actions\/upload-artifact@/i.test(action)) return false;
      }
    }
  }
  return true;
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
  let seen = 0;
  for (const [i, line] of source.split('\n').entries()) {
    const m = /^\s*(?:-\s*)?["']?uses["']?\s*:\s*(.*)$/.exec(line);
    if (m === null) continue;
    seen += 1;
    const pinned = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/.test((m[1] ?? '').trim());
    const local = LOCAL.test((m[1] ?? '').trim());
    if (!pinned && !local) found.push({ rule: 'action-not-pinned', file, line: i + 1 });
  }

  const action = isMap(doc['runs']);
  const jobs = action ? { action: { steps: map(doc['runs'])['steps'] } } : map(doc['jobs']);
  const steps = Object.values(jobs).flatMap((j) => list(map(j)['steps']).map(map));
  // The same from the parsed form, so that no way of writing `uses` escapes the look at the text.
  const uses = [...steps.map((s) => s['uses']), ...Object.values(jobs).map((j) => map(j)['uses'])];
  // One that the look at the text did not see is written in a form that has no room for the version.
  if (uses.filter((u) => u !== undefined).length > seen)
    add('action-not-pinned', 'write it on a line of its own');
  for (const u of uses.filter((x) => x !== undefined)) {
    if (!/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(text(u)) && !LOCAL.test(text(u))) add('action-not-pinned');
  }
  for (const s of steps) {
    // Stricter than naming the untrusted fields: an input or a variable can carry one of them too.
    const scripts = [s['run'], s['shell'], s['working-directory'], map(s['with'])['script']];
    if (scripts.some((v) => text(v).includes('${{'))) add('expression-in-script');
    if (/\beval\b|GITHUB_ENV|GITHUB_PATH/.test(text(s['run']))) add('script-runs-values');
    if (/^actions\/checkout@/i.test(text(s['uses'])) && map(s['with'])['persist-credentials'] !== false) {
      add('checkout-keeps-credentials');
    }
  }
  for (const [id, job] of Object.entries(jobs))
    if (!privateSteps(basename(file), id, map(job))) add('release-privacy', id);
  if (!imagesPinned(doc)) add('image-not-pinned');
  if (action) {
    if (secretsIn(doc).length > 0) add('secret-not-allowed', 'composite action');
    return found;
  }

  const name = basename(file);
  const on = triggers(doc['on']);
  for (const t of Object.keys(on)) if (!TRIGGERS.includes(t)) add('forbidden-trigger', t);
  if (Object.keys(on).length === 0) add('forbidden-trigger', 'none is named');
  const isInTime =
    name === 'upkeep.yml'
      ? isMonthly(on['schedule'])
      : name === 'evals.yml' && schedulesAllowed(on['schedule'], jobs);
  if ('schedule' in on && !isInTime) add('schedule-not-allowed');
  if (JSON.stringify(doc['permissions']) !== JSON.stringify({ contents: 'read' }))
    add('permissions-not-read-only');
  for (const part of [doc, ...Object.values(jobs).map(map)]) {
    if (text(part['defaults']).includes('${{')) add('expression-in-script', 'defaults');
  }
  for (const fault of draftFaults(on, jobs)) add('mac-for-a-draft', fault);
  const history = HISTORY_JOBS[name];
  if (history !== undefined && !historyWhole(doc, map(jobs[history]))) add('history-job-changed', history);
  if (secretsIn({ ...doc, jobs: null }).length > 0) add('secret-not-allowed', 'outside a job');

  const secretRule = SECRET_WORKFLOWS[name];
  const manualOnly = Object.keys(on).join() === 'workflow_dispatch';
  for (const [id, raw] of Object.entries(jobs)) {
    const job = map(raw);
    const secrets = secretsIn(job);
    const environment = isMap(job['environment']) ? job['environment']['name'] : job['environment'];
    const labels = labelsOf(job);
    const reusable = job['uses'] !== undefined;
    if (!reusable && (labels.length === 0 || labels.some((l) => !HOSTED.includes(l)))) {
      add('runner-not-hosted', id);
    }
    if (name !== 'evals.yml' && writes(job['permissions']) && !MAY_WRITE.includes(`${name}/${id}`)) {
      add('write-permission', id);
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
        (secrets.length === 0 || secretRule.isBare !== true) &&
        (job['if'] === secretRule.ref || waitsForOne(job, jobs, secretRule.ref));
      if (!right) add('secret-not-allowed', id);
    }
    if (secretRule !== undefined) {
      const cached = list(job['steps']).some(
        (s) =>
          /^actions\/cache/i.test(text(map(s)['uses'])) ||
          ['cache', 'package-manager-cache'].some(
            (k) => ![undefined, false].includes(map(map(s)['with'])[k] as false),
          ),
      );
      if (cached) add('cache-in-release', id);
    }
  }
  return found;
}

/** A workflow as data, for a test that holds it against the code that it starts. */
export const parsed = (source: string): unknown => parse(source);

/** Whether it runs only after a job that has this condition. A condition with a status of its own would run in any case. */
function waitsForOne(job: Record<string, unknown>, jobs: Record<string, unknown>, ref: string): boolean {
  const condition = text(job['if']);
  if (/\b(always|failure|cancelled)\s*\(/.test(condition)) return false;
  return list(job['needs']).some((id) => map(jobs[text(id)])['if'] === ref);
}

export function checkAll(root: string): Finding[] {
  const files = readdirSync(join(root, '.github'), { recursive: true, encoding: 'utf8' })
    .filter((f) => /^workflows\/[^/]+\.ya?ml$|(^|\/)action\.ya?ml$/.test(f))
    .map((f) => join('.github', f));
  if (!files.some((f) => f.startsWith('.github/workflows/'))) throw new Error('no workflows found');
  const found = files.sort().flatMap((f) => checkWorkflow(f, readFileSync(join(root, f), 'utf8')));
  for (const name of Object.keys(HISTORY_JOBS)) {
    const file = `.github/workflows/${name}`;
    const there = files.includes(file) && !found.some((f) => f.file === file && f.rule === 'unreadable');
    if (!there || !startsWhenNeeded(name, readFileSync(join(root, file), 'utf8'))) {
      found.push({ rule: 'history-not-scanned', file });
    }
  }
  return found;
}

if (isMain(import.meta.url)) report('check:workflows', checkAll(process.argv[2] ?? ROOT));
