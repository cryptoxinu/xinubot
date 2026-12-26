import { parse } from 'yaml';
import type { Gh } from '../owner-setup/github.ts';
import type { Pull, Run } from './facts.ts';

/** What lies there for the owner. A draft is offered to nobody. */
export interface Seen {
  version: string;
  isDraft: boolean;
}

/** GitHub, as far as a release needs it. The tests have a stand-in of it. */
export interface Remote {
  /** The newest run of this workflow for a commit, or with this title. */
  run(workflow: string, of: { commit: string } | { title: string }): Run | undefined;
  releases(): Seen[];
  /** What an installed Xinu Host is offered. */
  offered(): string | undefined;
  pull(branch: string): Pull | undefined;
  /** The secrets that this environment holds, by name, or nothing when it is not there. */
  secrets(environment: string): string[] | undefined;
  branch(name: string, commit: string): void;
  ask(o: { branch: string; title: string; body: string }): void;
  /** Only while the branch is still at this commit. */
  merge(pull: number, head: string): void;
  tag(name: string, commit: string): void;
  start(workflow: string, ref: string, inputs: Record<string, string>): void;
  /** Puts what a run has left under this name into the folder. */
  take(run: number, name: string, folder: string): void;
  /** Makes a published release the one that is offered. */
  offer(tag: string): void;
}

interface RunSeen {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  display_title: string;
}
interface JobsSeen {
  jobs: { name: string; conclusion: string | null }[];
}

const FAILED = ['failure', 'timed_out', 'cancelled', 'startup_failure', 'action_required'];

export class GitHubRemote implements Remote {
  readonly #gh: Gh;
  readonly #at: string;
  readonly #repository: string;

  constructor(gh: Gh, repository: string) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error(`"${repository}" is no repository`);
    this.#gh = gh;
    this.#repository = repository;
    this.#at = `repos/${repository}`;
  }

  #get<T>(path: string): T {
    return JSON.parse(this.#gh(['api', `${this.#at}/${path}`])) as T;
  }
  /** What GitHub has nothing of is no error. Any other answer is. */
  #find<T>(path: string): T | undefined {
    try {
      return this.#get<T>(path);
    } catch (e) {
      const { stderr = '', message } = e as Error & { stderr?: string };
      const said = stderr + message;
      if (/HTTP 404/.test(said)) return undefined;
      throw e;
    }
  }
  #send(method: 'POST' | 'PUT' | 'PATCH', path: string, body: object): void {
    this.#gh(['api', '--method', method, `${this.#at}/${path}`, '--input', '-'], JSON.stringify(body));
  }

  run(workflow: string, of: { commit: string } | { title: string }): Run | undefined {
    const query = 'commit' in of ? `head_sha=${of.commit}&per_page=1` : 'per_page=50';
    // A workflow that was never on the first branch of the repository is not known there.
    const { workflow_runs: runs } = this.#find<{ workflow_runs: RunSeen[] }>(
      `actions/workflows/${workflow}/runs?${query}`,
    ) ?? { workflow_runs: [] };
    const seen = runs.find((r) => 'commit' in of || r.display_title === of.title);
    if (seen === undefined) return undefined;
    const run = { id: seen.id, url: seen.html_url, failed: [] };
    if (seen.status !== 'completed')
      return { ...run, state: seen.status === 'waiting' ? 'waits' : 'running' };
    if (seen.conclusion === 'success') return { ...run, state: 'green' };
    const { jobs } = this.#get<JobsSeen>(`actions/runs/${seen.id}/jobs?per_page=100`);
    const failed = jobs.filter((j) => FAILED.includes(j.conclusion ?? '')).map((j) => j.name);
    return { ...run, state: 'red', failed };
  }

  releases(): Seen[] {
    return this.#get<{ tag_name: string; draft: boolean }[]>('releases?per_page=100').flatMap((r) => {
      const version = versionOf(r.tag_name);
      return version === undefined ? [] : [{ version, isDraft: r.draft }];
    });
  }
  offered(): string | undefined {
    const latest = this.#find<{ tag_name: string }>('releases/latest');
    return latest === undefined ? undefined : versionOf(latest.tag_name);
  }

  pull(branch: string): Pull | undefined {
    const [owner = ''] = this.#repository.split('/');
    const head = encodeURIComponent(`${owner}:${branch}`);
    const [seen] = this.#get<
      {
        number: number;
        html_url: string;
        state: string;
        merged_at: string | null;
        merge_commit_sha: string | null;
      }[]
    >(`pulls?head=${head}&state=all&per_page=1`);
    if (seen === undefined) return undefined;
    const pull = { number: seen.number, url: seen.html_url };
    if (seen.merged_at === null) return { ...pull, state: seen.state === 'open' ? 'open' : 'closed' };
    return {
      ...pull,
      state: 'merged',
      ...(seen.merge_commit_sha === null ? {} : { merged: seen.merge_commit_sha }),
    };
  }

  secrets(environment: string): string[] | undefined {
    const its = this.#find<{ secrets: { name: string }[] }>(
      `environments/${environment}/secrets?per_page=100`,
    );
    return its?.secrets.map((s) => s.name);
  }

  branch(name: string, commit: string): void {
    this.#ref(`refs/heads/${name}`, commit);
  }
  tag(name: string, commit: string): void {
    this.#ref(`refs/tags/${name}`, commit);
  }
  /** Whoever is second finds it there. It is the same act as long as it names the same commit. */
  #ref(ref: string, sha: string): void {
    try {
      this.#send('POST', 'git/refs', { ref, sha });
    } catch (e) {
      const there = this.#find<{ object: { sha: string } }>(`git/ref/${ref.slice('refs/'.length)}`);
      if (there === undefined) throw e;
      if (there.object.sha !== sha)
        throw new Error(`${ref} is there already and names another commit`, { cause: e });
    }
  }
  ask({ branch, title, body }: { branch: string; title: string; body: string }): void {
    this.#send('POST', 'pulls', { title, body, head: branch, base: 'main' });
  }
  merge(pull: number, head: string): void {
    this.#send('PUT', `pulls/${pull}/merge`, { sha: head, merge_method: 'merge' });
  }
  start(workflow: string, ref: string, inputs: Record<string, string>): void {
    this.#send('POST', `actions/workflows/${workflow}/dispatches`, { ref, inputs });
  }
  take(run: number, name: string, folder: string): void {
    this.#gh(['run', 'download', String(run), '--repo', this.#repository, '--name', name, '--dir', folder]);
  }
  offer(tag: string): void {
    const { id } = this.#get<{ id: number }>(`releases/tags/${tag}`);
    this.#send('PATCH', `releases/${id}`, { make_latest: 'true' });
  }
}

export const versionOf = (tag: string): string | undefined => /^mac-v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];

/** Which secrets the jobs of these workflows ask for, by the environment that has to hold them. */
export function secretsNeeded(workflows: readonly string[]): Map<string, Set<string>> {
  const needed = new Map<string, Set<string>>();
  for (const text of workflows) {
    const { jobs = {} } = parse(text) as {
      jobs?: Record<string, { environment?: string | { name: string } }>;
    };
    for (const job of Object.values(jobs)) {
      const { environment } = job;
      const name = typeof environment === 'object' ? environment.name : environment;
      if (name === undefined) continue;
      const names = needed.get(name) ?? new Set();
      for (const [, secret = ''] of JSON.stringify(job).matchAll(/\bsecrets\.([A-Z][A-Z0-9_]*)/g))
        names.add(secret);
      needed.set(name, names);
    }
  }
  return needed;
}
