import { PrivateFeed } from './private.ts';
import { parse } from 'yaml';
import { type Gh, endedName } from '../owner-setup/github.ts';
import type { Pull, Run } from './facts.ts';

export const OFFER = 'release-offer.yml';

/** What lies there for the owner. A draft is offered to nobody. */
export interface Seen {
  version: string;
  /** True until privately delivered. Every GitHub release remains a draft. */
  isDraft: boolean;
  /** Whether the owner has let go of it. Its draft stays, under a name of its own, and is never offered. */
  isEnded?: boolean;
  /** Still kept for Macs that installed it, but never offered again. */
  isWithdrawn?: boolean;
}

/**
 * Which run is meant. Whoever opens a request can bring a workflow of their own, with the same name, for the same commit
 * and newer than ours. So what started the run, its branch and its repository have to be right as well.
 */
export interface Wanted {
  by: readonly ('push' | 'workflow_dispatch' | 'pull_request')[];
  /** Or the tag that it was started on. */
  branch: string;
  commit?: string;
  title?: string;
  /** Only a run that has passed, also when a later one has not. */
  hasPassed?: true;
}

/** GitHub, as far as a release needs it. The tests have a stand-in of it. */
export interface Remote {
  /** Whose repository it is. A request from anywhere else names somebody else. */
  readonly owner: string;
  /** The newest matching run. An offer still under way takes precedence over a finished one. */
  run(workflow: string, wanted: Wanted): Run | undefined;
  releases(): Seen[];
  /** What an installed Xinu Host is offered. */
  offered(): string | undefined;
  deliver(version: string, commit: string, run: number): void;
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
  /** Marks the current release before offering the one before it. Safe to retry after either step. */
  withdraw(version: string, previous: string | undefined): void;
  /** Marks the draft of this tag as one that is never offered. It deletes nothing, and refuses what is public. */
  end(tag: string): void;
}

interface RunSeen {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  display_title: string;
  event: string;
  head_branch: string | null;
  head_sha: string;
  /** Nothing when a fork is gone. */
  head_repository: { full_name: string } | null;
}
interface RunsSeen {
  total_count?: number;
  workflow_runs: RunSeen[];
}
interface ReleaseSeen {
  id: number;
  tag_name: string;
  name: string | null;
  draft: boolean;
}
interface JobsSeen {
  jobs: { name: string; conclusion: string | null }[];
}

const FAILED = ['failure', 'timed_out', 'cancelled', 'startup_failure', 'action_required'];

export class GitHubRemote implements Remote {
  readonly #gh: Gh;
  readonly #feed: PrivateFeed;
  readonly #at: string;
  readonly #repository: string;
  readonly owner: string;

  constructor(gh: Gh, repository: string) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error(`"${repository}" is no repository`);
    this.#gh = gh;
    this.#feed = new PrivateFeed(gh, repository);
    this.#repository = repository;
    this.owner = repository.split('/')[0] ?? '';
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

  run(workflow: string, wanted: Wanted): Run | undefined {
    const { by, branch, commit, title, hasPassed } = wanted;
    const runs = by.flatMap((event) => {
      const query = new URLSearchParams({ event, branch, per_page: '100' });
      if (commit !== undefined) query.set('head_sha', commit);
      // A workflow that was never on the first branch of the repository is not known there.
      const path = `actions/workflows/${workflow}/runs?${query.toString()}`;
      const first = this.#find<RunsSeen>(path);
      if (first === undefined) return [];
      const all = [...first.workflow_runs];
      // Reruns keep their original id. A later failure on the first page says nothing about them.
      if (workflow === OFFER) {
        for (let page = 2; all.length < (first.total_count ?? all.length); page += 1) {
          const more = this.#get<RunsSeen>(`${path}&page=${page}`);
          if (more.workflow_runs.length === 0) throw new Error('GitHub returned an incomplete offer history');
          all.push(...more.workflow_runs);
        }
      }
      return all.filter((r) => r.event === event);
    });
    const isMeant = (r: RunSeen): boolean =>
      r.head_repository?.full_name.toLowerCase() === this.#repository.toLowerCase() &&
      r.head_branch === branch &&
      (commit === undefined || r.head_sha === commit) &&
      (title === undefined || r.display_title === title) &&
      (hasPassed !== true || (r.status === 'completed' && r.conclusion === 'success'));
    const matching = runs.filter(isMeant).sort((a, b) => b.id - a.id);
    const active = workflow === OFFER ? matching.find((r) => r.status !== 'completed') : undefined;
    const seen = active ?? matching[0];
    if (seen === undefined) return undefined;
    const run = { id: seen.id, url: seen.html_url, failed: [] };
    if (seen.status !== 'completed')
      return { ...run, state: seen.status === 'waiting' ? 'waits' : 'running' };
    if (seen.conclusion === 'success') return { ...run, state: 'green' };
    const { jobs } = this.#get<JobsSeen>(`actions/runs/${seen.id}/jobs?per_page=100`);
    const failed = jobs.filter((j) => FAILED.includes(j.conclusion ?? '')).map((j) => j.name);
    return { ...run, state: 'red', failed };
  }

  #shown(): ReleaseSeen[] {
    const releases: ReleaseSeen[] = [];
    for (let page = 1; ; page += 1) {
      const more = this.#get<ReleaseSeen[]>(`releases?per_page=100${page === 1 ? '' : `&page=${page}`}`);
      releases.push(...more);
      if (more.length < 100) return releases;
    }
  }
  releases(): Seen[] {
    const index = this.#feed.read();
    const versions: Seen[] = Object.keys(index.lists).map((version) => ({
      version,
      isDraft: false,
      isEnded: false,
      ...(index.withdrawn.includes(version) ? { isWithdrawn: true } : {}),
    }));
    for (const r of this.#shown()) {
      const version = versionOf(r.tag_name);
      if (version === undefined) continue;
      if (!r.draft) throw new Error('A Mac release is public. Stop distribution and check its visibility.');
      if (!Object.hasOwn(index.lists, version))
        versions.push({ version, isDraft: true, isEnded: r.name === endedName(version) });
    }
    return versions;
  }
  offered(): string | undefined {
    return this.#feed.read().current;
  }
  deliver(version: string, commit: string, run: number): void {
    const drafts = this.#shown().filter((r) => r.tag_name === `mac-v${version}`);
    if (drafts.length !== 1 || !drafts[0]?.draft || drafts[0].name !== `Xinu Host ${version}`)
      throw new Error('The approved draft is no longer the only draft of this tag');
    this.#feed.deliver(version, commit, run);
  }

  pull(branch: string): Pull | undefined {
    const head = encodeURIComponent(`${this.owner}:${branch}`);
    const [seen] = this.#get<
      {
        number: number;
        html_url: string;
        state: string;
        draft: boolean;
        head: { sha: string };
        merged_at: string | null;
        merge_commit_sha: string | null;
      }[]
    >(`pulls?head=${head}&state=all&per_page=1`);
    if (seen === undefined) return undefined;
    const pull = {
      ...{ number: seen.number, url: seen.html_url },
      ...{ head: seen.head.sha, isDraft: seen.draft },
    };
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
    const { artifacts } = this.#get<{ artifacts: { name: string; expired: boolean }[] }>(
      `actions/runs/${run}/artifacts?per_page=100`,
    );
    if (!artifacts.some((a) => a.name === name && !a.expired))
      throw new Error(
        `GitHub has thrown away what it made, as it does after a week. Start "prove" again on that branch, and go on when it is green: https://github.com/${this.#repository}/actions/workflows/prove.yml`,
      );
    this.#gh(['run', 'download', String(run), '--repo', this.#repository, '--name', name, '--dir', folder]);
  }
  withdraw(version: string, previous: string | undefined): void {
    this.#feed.withdraw(version, previous);
  }
  end(tag: string): void {
    if (Object.hasOwn(this.#feed.read().lists, versionOf(tag) ?? ''))
      throw new Error('This draft has been delivered already');
    // Two drafts can have the same tag, when the job that lays it was started again.
    const its = this.#shown().filter((r) => r.tag_name === tag);
    if (its.length === 0) throw new Error(`${tag} has no draft any more`);
    if (its.some((r) => !r.draft)) throw new Error(`${tag} is public, so nobody can let go of it`);
    const name = endedName(versionOf(tag) ?? tag);
    const body =
      'The owner let go of this version before anybody was offered it. Its number is not used again.';
    for (const { id } of its) this.#send('PATCH', `releases/${id}`, { name, body });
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
