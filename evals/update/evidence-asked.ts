/**
 * What GitHub, the services and the checkout say of a release (lane L33, rule 19), written down for `release-evidence.ts`:
 *
 *   node evals/update/evidence-asked.ts <files of the release> <evidence> <tag> <commit> <owner/name> <run that signed>
 *
 * It judges nothing and changes nothing. What cannot be asked is missing afterwards, and the check then names it. So when a
 * service was away, the job is started once more. `GH_TOKEN` only reads: the checks of the commit, and the logs of the run.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOCUMENT_ADDRESS } from '../../daemon/src/connections/client-metadata.ts';
import { readDirectory } from '../../daemon/src/connections/directory.ts';
import { isRepository } from '../../daemon/src/update/fetch.ts';
import { probeAll } from '../../tools/directory/probe.ts';
import { withWayOut } from '../../tools/directory/way-out.ts';
import { ROOT, isMain } from '../../tools/src/lib.ts';
import { textMatches } from '../../tools/src/leak-rules.ts';
import { makersAnswers } from '../../tools/src/vulns.ts';
import { parsed } from '../../tools/src/workflows.ts';
import { logsOf } from './evidence-flows.ts';
import { ON_THE_RUNNER } from './evidence-lists.ts';
import { type Fields, fieldsOf, listOf } from './evidence-record.ts';
import { ourTree } from './evidence-tree.ts';
import { aboutOf, writeAll } from './evidence-write.ts';
import { GATES } from './release-check.ts';

/** The answer of GitHub to a path of the repository. */
export type Ask = (path: string) => Promise<string>;

const askOf =
  (repository: string, token: string): Ask =>
  async (path) => {
    const got = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(120_000),
    });
    if (!got.ok) throw new Error(`GitHub answers ${String(got.status)}`);
    return got.text();
  };

/** The runs of both gates on the commit, with the fields that count. */
export async function gatesSeen(ask: Ask, commit: string): Promise<Fields> {
  const of = async (gate: string): Promise<Fields[]> => {
    const said = await ask(`commits/${commit}/check-runs?check_name=${gate}&per_page=100`);
    return listOf(fieldsOf(JSON.parse(said))['check_runs']).map((v) => {
      const { name, head_sha, status, conclusion, started_at, app } = fieldsOf(v);
      const slug = app === null ? null : { slug: fieldsOf(app)['slug'] };
      return { name, head_sha, status, conclusion, started_at, app: slug };
    });
  };
  const checks: Record<string, Fields[]> = {};
  for (const gate of GATES) checks[gate] = await of(gate);
  return { checks };
}

const STEP = '##[group]Run ';
const END = 'Cleaning up orphan processes';
/** What stands in the log of a job, without a word of it. */
export function logSeen(text: string): Fields {
  const lines = text
    .split('\n')
    .map((line) => line.replace(/^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z /, '').trimEnd());
  const steps = lines.flatMap((line) => (line.startsWith(STEP) ? [line.slice(STEP.length)] : []));
  // The words of a program may be the same, so only what comes after the last step is the runner's.
  const last = lines.findLastIndex((line) => line.startsWith(STEP));
  const findings = lines
    .flatMap((line) => [...textMatches(line).values()].flat())
    .filter((value) => !ON_THE_RUNNER.test(value)).length;
  return { steps, ended: lines.indexOf(END, last + 1) > last, findings };
}

/** The logs of these jobs, in the run that has signed. */
export async function logsSeen(ask: Ask, run: string, names: readonly string[]): Promise<Fields> {
  const jobs = listOf(
    fieldsOf(JSON.parse(await ask(`actions/runs/${run}/jobs?filter=latest&per_page=100`)))['jobs'],
  );
  const logs: Record<string, Fields> = {};
  for (const name of names) {
    const job = jobs.map(fieldsOf).find((j) => j['name'] === name);
    if (job === undefined) throw new Error(`the run has no job ${name}`);
    logs[name] = logSeen(await ask(`actions/jobs/${String(job['id'])}/logs`));
  }
  return { logs };
}

function audited(): Fields {
  const run = spawnSync('pnpm', ['audit', '--prod', '--json'], {
    ...{ cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  });
  return fieldsOf(JSON.parse(run.stdout));
}

async function documentSeen(): Promise<Fields> {
  const address = DOCUMENT_ADDRESS;
  if (address === null) return { address, sha256: null };
  const got = await fetch(address, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!got.ok) throw new Error(`the document answers ${String(got.status)}`);
  return {
    address,
    sha256: createHash('sha256')
      .update(Buffer.from(await got.arrayBuffer()))
      .digest('hex'),
  };
}

async function directorySeen(): Promise<Fields> {
  const directory = readDirectory();
  const rows = await withWayOut((http) => probeAll(directory, http));
  for (const { id, faults } of rows) if (faults.length > 0) console.error(`${id}: ${faults.join('; ')}`);
  return { rows, leftOut: directory.leftOut };
}

if (isMain(import.meta.url)) {
  const usage =
    'usage: evidence-asked.ts <files of the release> <evidence> <tag> <commit> <owner/name> <run that signed>';
  const { about, more } = aboutOf(process.argv.slice(2), usage);
  const [repository = '', run = '', ...rest] = more;
  const token = process.env['GH_TOKEN'] ?? '';
  if (!isRepository(repository) || !/^\d+$/.test(run) || rest.length > 0 || token === '')
    throw new Error(usage);
  const ask = askOf(repository, token);
  await writeAll(about, {
    gates: () => gatesSeen(ask, about.commit),
    // The list that goes out with the release, and not one that is made here.
    dependencies: () => ({
      packages: listOf(
        fieldsOf(JSON.parse(readFileSync(join(about.release, 'dependencies.json'), 'utf8')))['packages'],
      ),
    }),
    faults: async () => {
      const makers = Object.entries(await makersAnswers());
      const lists = makers.map(([name, answer]) => [name, listOf(JSON.parse(answer))]);
      return { audit: audited(), makers: Object.fromEntries(lists) as Fields };
    },
    logs: () => logsSeen(ask, run, logsOf(fieldsOf(parsed(ourTree.workflow('release-mac.yml'))))),
    directory: directorySeen,
    'client-document': documentSeen,
  });
}
