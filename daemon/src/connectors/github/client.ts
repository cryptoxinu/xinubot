import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type Got, type Http, retryAfter } from '../../web/http.ts';
import { ProviderRefused, isObject, jsonOf, textIn } from '../shared/api-reader.ts';
import { mayRecover } from './inside.ts';

const ORIGIN = 'https://api.github.com';
const ANSWER_MS = 30_000;
const MOST_BYTES = 16 * 1024 * 1024;
const PER_PAGE = 100;
const MOST_REPOS = 20;
const MOST_PAGES = 10;
/** GitHub gives the files of a commit or a comparison all at once. */
const MOST_FILES = 300;

export type GitHubFailure = 'failure' | 'timed_out';
export interface GitHubRun {
  id: number;
  attempt: number;
  workflowId: number;
  actorId: number | null;
  /** Only a match with the signed repository's id proves this is not a fork. */
  headRepoId: number | null;
  /** Private outside text. May only filter successes in this same workflow. */
  branch: string | null;
  /** What caused it, such as `push`. It decides whether a stranger can have. Empty when GitHub did not say. */
  event: string;
  /** When the run was first created. Further attempts keep it. Absent when GitHub gave no readable time. */
  createdAt?: string;
}
export interface GitHubFailedRun extends GitHubRun {
  runNumber: number;
  createdAt: string;
}
export interface GitHubReview {
  id: number;
  number: number;
  /** Somebody of the repository wrote it, on a branch of the repository itself. What stands in a fork is from outside. */
  insider: boolean;
  /** When the pull request was opened, not when the review was asked for. Absent as for a run. */
  createdAt?: string;
}
export interface GitHubPage<T> {
  etag: string | null;
  /** Null means keep the previous page, including whether it was whole. */
  items: readonly T[] | null;
  /** An item missing from a partial page need not have gone away. */
  more: boolean;
  /** Pull ids explicitly seen without a direct request for this owner, even on an incomplete list. */
  notRequested?: readonly number[];
}

/** A job that failed, for whoever looks at its log. */
export interface GitHubJob {
  id: number;
  name: string;
  /** The names of the steps that failed. */
  steps: string[];
}
/** What a failed run was of. All of it is text from outside. */
export interface GitHubRunAbout {
  workflow: string;
  title: string;
  /** The commit that it checked. */
  sha: string;
  branch: string | null;
  /** The pull request within the same repository that it belongs to, if there is one, with the commit that it goes into. */
  pull: { number: number; base: string } | null;
}
/** What was committed when a check failed. */
export interface GitHubChecked {
  change: GitHubChange;
  /** Something newer is on its branch by now, or the branch is gone. */
  isOld: boolean;
}
/** What the token of a connection can read, tried on one repository that it shows. */
export interface GitHubReach {
  hasRepository: boolean;
  refused: readonly GitHubKind[];
}
export type GitHubKind = 'runs' | 'pulls' | 'commits';
export interface GitHubChange {
  title: string;
  description: string;
  files: { name: string; status: string; patch: string }[];
  /** GitHub names more files than were read. */
  more: boolean;
}

/** The time that all reads of one look share. */
export interface GitHubLimit {
  /** Ends when no time is left. */
  signal: AbortSignal;
  /** In milliseconds, and nothing or less once it is over. */
  left(): number;
}
/** What the later pages of a look may still take. `signal` ends them early, as that of the account does. */
export interface GitHubReads {
  left: number;
  signal?: AbortSignal;
}
/**
 * How far earlier looks came with a list. It stands in the saved position, so there are only digests and counts in
 * it, and nothing that GitHub wrote. What the pages held has been handed over in the look that read them.
 */
export type GitHubReached = {
  /** Of each page that was read, in order. */
  pages: string[];
  rows: number;
  total: number | null;
  /** So many of the pages were found unchanged after the last one was read. Null: that one is still to come. */
  checked: number | null;
};
/** What the first page of a list is read with. */
export interface GitHubStart {
  etag?: string | null | undefined;
  /** So long at most. */
  ms?: number | undefined;
  reached?: GitHubReached | undefined;
}
/** Narrows one read. The signal of the account always counts as well. */
interface Bounds {
  signal?: AbortSignal | undefined;
  ms?: number | undefined;
}

/** Where GitHub keeps the logs of its runners. The address is good for a minute and names the job by itself. */
const LOG_HOSTS = ['.blob.core.windows.net', '.actions.githubusercontent.com'];
/** The end of a log says why it failed. */
const LOG_BYTES = 128 * 1024;

/**
 * A connection of its own. No general address, method or next-page link goes through this client. It follows one
 * redirect, that of a log, to the stores of GitHub alone and without the token.
 */
export class GitHubClient {
  readonly #http: Pick<Http, 'ask'>;
  readonly #clock: Clock;
  /** By name the id that was signed with it. Null: only its id can be looked up. */
  readonly #repos: ReadonlyMap<string, number | null>;

  /**
   * At sign-in the owner alone can be read, before any repositories have been chosen. By their names alone they can only be
   * identified: a name can be given to another repository later, so all else needs the ids that were signed.
   */
  constructor(o: {
    http: Pick<Http, 'ask'>;
    clock: Clock;
    repos: readonly string[] | Readonly<Record<string, { id: number }>>;
  }) {
    const all = isNames(o.repos)
      ? o.repos.map((name) => [name, null] as const)
      : Object.entries(o.repos).map(([name, repo]) => [name, repo.id] as const);
    if (all.length > MOST_REPOS || !all.every(([name, own]) => validRepo(name) && (own === null || own > 0)))
      throw new XinuError('invalid_argument', 'give GitHub repository names as owner/repository');
    this.#repos = new Map(all);
    this.#http = o.http;
    this.#clock = o.clock;
  }

  /** One limit over everything that `use` reads, by the clock that only goes forward. */
  async within<T>(ms: number, use: (limit: GitHubLimit) => Promise<T>): Promise<T> {
    const over = new AbortController();
    const end = this.#clock.elapsed() + ms;
    const timer = this.#clock.setTimer(ms, () => over.abort());
    try {
      return await use({ signal: over.signal, left: () => end - this.#clock.elapsed() });
    } finally {
      timer.cancel();
    }
  }

  async owner(c: Credentials): Promise<{ id: number }> {
    const got = await this.#get(c, '/user');
    return { id: id(record(jsonOf(got.body))['id']) };
  }

  async repository(c: Credentials, repo: string): Promise<{ id: number; defaultBranch: string }> {
    const got = await this.#get(c, this.#path(repo));
    const row = record(jsonOf(got.body));
    if (textIn(row, 'full_name').toLowerCase() !== repo.toLowerCase()) throw unreadable();
    return { id: id(row['id']), defaultBranch: branch(row['default_branch']) };
  }

  /** One thing of each kind that the notices need. What fails for another reason than the token says so. */
  async reach(c: Credentials): Promise<GitHubReach> {
    const got = await this.#get(c, `/user/repos?sort=pushed&per_page=${PER_PAGE}`);
    const rows = page(jsonOf(got.body));
    // Anybody may read a public one, so a private one says more.
    const row = rows.find((x) => x['private'] === true) ?? rows[0];
    if (row === undefined) return { hasRepository: false, refused: [] };
    const name = textIn(row, 'full_name');
    if (!validRepo(name)) throw unreadable();
    const refused: GitHubKind[] = [];
    for (const [kind, path] of [
      ['runs', 'actions/runs'],
      ['pulls', 'pulls'],
      ['commits', 'commits'],
    ] as const) {
      const got = await this.#ask(c, `/repos/${name}/${path}?per_page=1`, {}, (x) => x === 200);
      // 409: there is no commit yet, and only who may read them is told so.
      if (got.status === 200 || (kind === 'commits' && got.status === 409)) continue;
      try {
        this.#refuse(got);
      } catch (error) {
        const isRefused =
          (error instanceof ConnectionError && error.reason === 'more_access_needed') || got.status === 404;
        if (!isRefused) throw error;
        refused.push(kind);
      }
    }
    return { hasRepository: true, refused };
  }

  /** Reads the first page only. The caller decides which lists go on. */
  async runs(
    c: Credentials,
    repo: string,
    status: GitHubFailure,
    from: GitHubStart = {},
  ): Promise<GitHubList<GitHubRun>> {
    if (status !== 'failure' && status !== 'timed_out')
      throw new XinuError('invalid_argument', 'only failed or timed out runs can be read');
    const own = this.#signed(repo);
    const path = `${this.#path(repo)}/actions/runs?status=${status}&per_page=${PER_PAGE}`;
    const list = new GitHubList(
      (n, last, bounds) => this.#get(c, numbered(path, n), last, bounds),
      'runs',
      (row) => (conclusion(ofRepo(row, 'repository', own)) === status ? runOf(row) : null),
    );
    await list.start(from);
    return list;
  }

  /** Reads the first page only. The caller decides which lists go on. */
  async reviews(
    c: Credentials,
    repo: string,
    ownerId: number,
    from: GitHubStart = {},
  ): Promise<GitHubList<GitHubReview>> {
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0)
      throw new XinuError('invalid_argument', 'give the id of the GitHub owner');
    const own = this.#signed(repo);
    const path = `${this.#path(repo)}/pulls?state=open&sort=updated&direction=desc&per_page=${PER_PAGE}`;
    const list = new GitHubList(
      (n, last, bounds) => this.#get(c, numbered(path, n), last, bounds),
      'pulls',
      (row) => reviewOf(row, own, ownerId),
    );
    await list.start(from);
    return list;
  }

  async review(
    c: Credentials,
    repo: string,
    pullNumber: number,
    ownerId: number,
  ): Promise<GitHubReview | null> {
    requireId(pullNumber);
    requireId(ownerId);
    const own = this.#signed(repo);
    const got = await this.#get(c, `${this.#path(repo)}/pulls/${pullNumber}`);
    return reviewOf(record(jsonOf(got.body)), own, ownerId);
  }

  async failedRun(c: Credentials, repo: string, runId: number): Promise<GitHubFailedRun | null> {
    requireId(runId);
    const row = await this.#run(c, repo, runId);
    const result = conclusion(row);
    if (result !== 'failure' && result !== 'timed_out') return null;
    const createdAt = textIn(row, 'created_at');
    if (!validTime(createdAt)) throw unreadable();
    return { ...runOf(row), runNumber: id(row['run_number']), createdAt };
  }

  async #run(c: Credentials, repo: string, runId: number): Promise<JsonObject> {
    const own = this.#signed(repo);
    const got = await this.#get(c, `${this.#path(repo)}/actions/runs/${runId}`);
    return ofRepo(record(jsonOf(got.body)), 'repository', own);
  }

  /**
   * Include the same second, then order by workflow run number. Each page is taken off `reads`. Null: they were used up
   * before it was known.
   */
  async hasLaterSuccess(
    c: Credentials,
    repo: string,
    run: GitHubFailedRun,
    reads: GitHubReads,
  ): Promise<boolean | null> {
    const { workflowId, createdAt } = run;
    requireId(workflowId);
    if (!validTime(createdAt)) throw new XinuError('invalid_argument', 'give the start of the GitHub run');
    const path = `${this.#path(repo)}/actions/workflows/${workflowId}/runs`;
    const since = encodeURIComponent(`>=${createdAt}`);
    let query = `${path}?status=success&created=${since}&per_page=${PER_PAGE}`;
    let pages = new Pages();
    let n = 1;
    for (let read = 1; read <= MOST_PAGES; read++) {
      if (reads.left <= 0) return null;
      reads.left--;
      const { rows, state } = pages.read(await this.#get(c, numbered(query, n)), 'success');
      if (rows.some((row) => recovered(row, run))) return true;
      if (state === 'complete') return false;
      if (state === 'gap') break;
      if (read === 1 && run.branch !== null) {
        // Restart at page one of this branch so unrelated traffic cannot crowd out its runs.
        query += '&' + new URLSearchParams({ branch: branch(run.branch) }).toString();
        pages = new Pages();
      } else n++;
    }
    // A partial answer cannot prove that the failure still stands.
    throw unreadable();
  }

  // -- What a run of a model is given to read

  /** The jobs of this attempt that failed. */
  async failedJobs(c: Credentials, repo: string, runId: number, attempt: number): Promise<GitHubJob[]> {
    requireId(runId);
    requireId(attempt);
    const path = `${this.#path(repo)}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=${PER_PAGE}`;
    const jobs = page(record(jsonOf((await this.#get(c, path)).body))['jobs']);
    const hasFailed = (row: JsonObject) => ['failure', 'timed_out'].includes(textIn(row, 'conclusion'));
    return jobs.filter(hasFailed).map((job) => {
      const steps = Array.isArray(job['steps']) ? job['steps'].map(record) : [];
      return {
        ...{ id: id(job['id']), name: textIn(job, 'name') },
        steps: steps.filter(hasFailed).map((step) => textIn(step, 'name')),
      };
    });
  }

  async runAbout(c: Credentials, repo: string, runId: number): Promise<GitHubRunAbout> {
    requireId(runId);
    const own = this.#signed(repo);
    const row = await this.#run(c, repo, runId);
    const pulls = Array.isArray(row['pull_requests']) ? row['pull_requests'].map(record) : [];
    // GitHub names every open pull request with that branch, also those between other repositories.
    const pull = pulls.find((x) => repoOf(x, 'base') === own && repoOf(x, 'head') === own);
    return {
      ...{ workflow: textIn(row, 'name'), title: textIn(row, 'display_title') },
      sha: sha(row['head_sha']),
      branch: typeof row['head_branch'] === 'string' ? branch(row['head_branch']) : null,
      pull:
        pull === undefined ? null : { number: id(pull['number']), base: sha(record(pull['base'])['sha']) },
    };
  }

  /** The words of a pull request and its first files, as it stands now. */
  async change(c: Credentials, repo: string, pullNumber: number): Promise<GitHubChange> {
    const { title, description, count } = await this.#pull(c, repo, pullNumber);
    const path = `${this.#path(repo)}/pulls/${pullNumber}/files?per_page=${PER_PAGE}`;
    const files = page(jsonOf((await this.#get(c, path)).body));
    return { title, description, files: files.map(fileOf), more: count > files.length };
  }

  /** What the commit of a check changed: all that its pull request held by then, or else what it did to the commit before. */
  async checked(c: Credentials, repo: string, run: GitHubRunAbout): Promise<GitHubChecked> {
    const { pull } = run;
    if (pull === null) {
      const row = record(jsonOf((await this.#get(c, `${this.#path(repo)}/commits/${run.sha}`)).body));
      const [title = '', ...lines] = textIn(record(row['commit']), 'message').split('\n');
      const change = { title, description: lines.join('\n').trim(), ...filesOf(row) };
      return { change, isOld: await this.#hasMoved(c, repo, run) };
    }
    const { title, description, head } = await this.#pull(c, repo, pull.number);
    // Three dots: from where the branch began, and nothing that others have added to its base since.
    const path = `${this.#path(repo)}/compare/${pull.base}...${run.sha}?per_page=1`;
    const row = record(jsonOf((await this.#get(c, path)).body));
    return { change: { title, description, ...filesOf(row) }, isOld: head !== run.sha };
  }

  async #hasMoved(c: Credentials, repo: string, run: GitHubRunAbout): Promise<boolean> {
    if (run.branch === null) return false;
    const name = run.branch.split('/').map(encodeURIComponent).join('/');
    try {
      const got = await this.#get(c, `${this.#path(repo)}/git/ref/heads/${name}`);
      return sha(record(record(jsonOf(got.body))['object'])['sha']) !== run.sha;
    } catch (error) {
      // The branch is not there any more, or it was a tag.
      if (error instanceof XinuError && error.code === 'not_found') return true;
      throw error;
    }
  }

  async #pull(
    c: Credentials,
    repo: string,
    pullNumber: number,
  ): Promise<{ title: string; description: string; head: string; count: number }> {
    requireId(pullNumber);
    const own = this.#signed(repo);
    const got = await this.#get(c, `${this.#path(repo)}/pulls/${pullNumber}`);
    const row = ofRepo(record(jsonOf(got.body)), 'base', own);
    const count = row['changed_files'];
    return {
      ...{ title: textIn(row, 'title'), description: textIn(row, 'body') },
      ...{ head: sha(record(row['head'])['sha']), count: typeof count === 'number' ? count : 0 },
    };
  }

  /** The end of the log of one job. */
  async logEnd(c: Credentials, repo: string, jobId: number): Promise<string> {
    requireId(jobId);
    const got = await this.#ask(c, `${this.#path(repo)}/actions/jobs/${jobId}/logs`, {}, () => false);
    if (got.status !== 302) this.#refuse(got);
    const url = logAddress(got.headers.location);
    const piece = (range: string): Promise<Got> =>
      this.#http.ask({
        ...{ url, method: 'GET', signal: signalOf(c), asker: { credentialId: 'github-log' } },
        ...{ totalMs: ANSWER_MS, maxBytes: MOST_BYTES, headers: { range } },
        wants: (status) => status === 200 || status === 206,
      });
    // The store counts from the beginning alone, so its length is asked first.
    const first = await piece('bytes=0-0');
    // An empty log has no first byte.
    if (first.status === 416) return '';
    if (first.status === 200) return endOf(first.body);
    const size = Number(/^bytes 0-0\/(\d+)$/.exec(first.headers['content-range'] ?? '')?.[1]);
    if (first.status !== 206 || !Number.isSafeInteger(size)) throw unreadable();
    const { status, body } = await piece(`bytes=${Math.max(0, size - LOG_BYTES)}-`);
    if (status !== 206 && status !== 200) throw unreadable();
    return endOf(body);
  }

  #path(repo: string): string {
    if (!this.#repos.has(repo)) throw new XinuError('policy_blocked', 'this repository was not chosen');
    return `/repos/${repo}`;
  }
  #signed(repo: string): number {
    const own = this.#repos.get(repo);
    if (typeof own !== 'number') throw new XinuError('policy_blocked', 'this repository was not chosen');
    return own;
  }

  // ApiReader.json accepts objects only and does not expose 304 or the headers a watcher needs.
  async #get(c: Credentials, path: string, etag?: string | null, bounds: Bounds = {}): Promise<Got> {
    const got = await this.#ask(c, path, bounds, (status) => status === 200, etag);
    if (got.status === 200 || (got.status === 304 && tag(etag) !== null)) return got;
    return this.#refuse(got);
  }

  #ask(
    c: Credentials,
    path: string,
    bounds: Bounds,
    wants: (status: number) => boolean,
    etag?: string | null,
  ): Promise<Got> {
    const own = signalOf(c);
    const signal = bounds.signal ? AbortSignal.any([own, bounds.signal]) : own;
    if (signal.aborted) throw new XinuError('paused', 'what used this account was ended');
    const token = c.entry('token')?.trim();
    if (!token) throw new ConnectionError('key_missing');
    if (!/^github_pat_\w{1,256}$/.test(token)) throw new ConnectionError('key_rejected');
    const previous = tag(etag);
    return this.#http.ask({
      url: new URL(ORIGIN + path),
      method: 'GET',
      signal,
      asker: { credentialId: 'github-notices' },
      totalMs: Math.min(ANSWER_MS, bounds.ms ?? ANSWER_MS),
      maxBytes: MOST_BYTES,
      wants,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        ...(previous === null ? {} : { 'if-none-match': previous }),
      },
    });
  }

  #refuse({ status, headers }: Got): never {
    if (status === 401) throw new ConnectionError('expired');
    if (status === 404) throw new XinuError('not_found', 'GitHub could not find this resource');
    if (status === 403 || status === 429) {
      const now = this.#clock.now();
      const wait = retryAfter(headers, now);
      const exhausted = headers['x-ratelimit-remaining'] === '0';
      if (status === 403 && !exhausted && wait === undefined) throw new ConnectionError('more_access_needed');
      const reset = Number(headers['x-ratelimit-reset']) * 1000;
      const untilReset = exhausted && Number.isSafeInteger(reset) ? reset - now : 0;
      const retryAfterMs = Math.max(wait ?? 0, untilReset) || 60_000;
      throw new XinuError('provider_capacity', 'GitHub asked us to wait', { retryAfterMs });
    }
    if (status >= 500) throw new ConnectionError('server_unreachable');
    throw new ProviderRefused({ status, codes: [] }, 'GitHub');
  }
}

const signalOf = (c: Credentials): AbortSignal => c.signal ?? new AbortController().signal;
function logAddress(location: string | undefined): URL {
  const url = location !== undefined && URL.canParse(location) ? new URL(location) : null;
  const isGitHubs =
    url?.protocol === 'https:' && url.port === '' && LOG_HOSTS.some((host) => url.hostname.endsWith(host));
  if (url === null || !isGitHubs) throw unreadable();
  return url;
}
const endOf = (body: Buffer): string => body.subarray(-LOG_BYTES).toString('utf8');

function requireId(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new XinuError('invalid_argument', 'give a positive GitHub id');
}
function validTime(value: string): boolean {
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) && Number.isFinite(Date.parse(value));
}
function conclusion(row: JsonObject): string | null {
  if (!textIn(row, 'status')) throw unreadable();
  if (row['status'] !== 'completed') return null;
  const result = textIn(row, 'conclusion');
  if (!result) throw unreadable();
  return result;
}
function createdOf(row: JsonObject): { createdAt?: string } {
  const createdAt = textIn(row, 'created_at');
  return validTime(createdAt) ? { createdAt } : {};
}
function runOf(row: JsonObject): GitHubRun {
  return {
    id: id(row['id']),
    attempt: id(row['run_attempt']),
    workflowId: id(row['workflow_id']),
    actorId: idOf(row['actor']),
    headRepoId: idOf(row['head_repository']),
    branch: row['head_branch'] === null ? null : branch(row['head_branch']),
    event: textIn(row, 'event'),
    ...createdOf(row),
  };
}
function recovered(row: JsonObject, run: GitHubFailedRun): boolean {
  if (conclusion(row) !== 'success') return false;
  const other = runOf(row);
  if (other.workflowId !== run.workflowId || other.headRepoId !== run.headRepoId) return false;
  // A rerun can finish between reads. Two absent branches never identify the same branch.
  if (other.id === run.id) return other.attempt >= run.attempt;
  if (run.branch === null || other.branch !== run.branch || !mayRecover(other, run)) return false;
  return id(row['run_number']) > run.runNumber;
}
function reviewOf(row: JsonObject, own: number, ownerId: number): GitHubReview | null {
  ofRepo(row, 'base', own);
  if (row['state'] === 'closed') return null;
  const reviewers = row['requested_reviewers'];
  if (row['state'] !== 'open' || !Array.isArray(reviewers)) throw unreadable();
  const ids = reviewers.map((r) => id(record(r)['id']));
  if (!ids.includes(ownerId)) return null;
  return {
    id: id(row['id']),
    number: id(row['number']),
    insider:
      ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(textIn(row, 'author_association')) &&
      repoOf(row, 'head') === own,
    ...createdOf(row),
  };
}

/** The id of the repository on this side of a pull request. Null: it is gone, as a fork that was deleted. */
const repoOf = (row: JsonObject, side: 'base' | 'head'): number | null =>
  isObject(row[side]) ? idOf(row[side]['repo']) : null;
/**
 * The answer, when it is of the repository that was signed. Its name may stand for another one by now, or lead there: then
 * the signed one is not to be found, and nothing of the other is used.
 */
function ofRepo(row: JsonObject, of: 'base' | 'repository', own: number): JsonObject {
  const found = of === 'base' ? repoOf(row, 'base') : idOf(row['repository']);
  if (found !== own)
    throw new XinuError('not_found', 'this is another GitHub repository than the signed one');
  return row;
}
const fileOf = (file: JsonObject): GitHubChange['files'][number] => ({
  ...{ name: textIn(file, 'filename'), status: textIn(file, 'status') },
  // A file that is not text, or that is very large, has none.
  patch: textIn(file, 'patch'),
});
function filesOf(row: JsonObject): Pick<GitHubChange, 'files' | 'more'> {
  const files = page(row['files'], MOST_FILES);
  // GitHub does not say here how many there are.
  return { files: files.map(fileOf), more: files.length === MOST_FILES };
}
const isNames = (repos: readonly string[] | Readonly<Record<string, unknown>>): repos is readonly string[] =>
  Array.isArray(repos);

function validRepo(repo: string): boolean {
  return typeof repo === 'string' && /^[\w-]{1,39}\/[\w.-]{1,100}$/.test(repo) && !/\/\.+$/.test(repo);
}

/** One bounded validator. In particular a wildcard cannot hide every change. */
function tag(value?: string | null): string | null {
  return typeof value === 'string' && /^(?:W\/)?"[!#-~]{1,128}"$/.test(value) ? value : null;
}
function unchanged(got: Got, previous?: string | null): GitHubPage<never> {
  return { items: null, etag: tag(got.headers.etag) ?? tag(previous), more: false };
}
function numbered(path: string, n: number): string {
  return n === 1 ? path : `${path}&page=${n}`;
}

type Kind = 'pulls' | 'runs' | 'success';
type PageState = 'next' | 'gap' | 'complete';
type AskPage = (n: number, etag?: string | null, bounds?: Bounds) => Promise<Got>;

/**
 * One list, read a page at a time, so that whoever holds the reads of a look can share them out. It is
 * whole only once nothing can have slipped across a page boundary unseen while it was read. That may take
 * several looks: the next one goes on from what this one reached, as long as the first page stayed as it was.
 */
export class GitHubList<T extends { id: number }> {
  readonly #ask: AskPage;
  readonly #kind: 'pulls' | 'runs';
  readonly #select: (row: JsonObject) => T | null;
  readonly #looks: { etag: string | null; order: string }[] = [];
  readonly #items: T[] = [];
  readonly #passed = new Set<number>();
  #pages = new Pages();
  #same: GitHubPage<never> | undefined;
  #etag: string | null = null;
  /** What it takes to see it through: more pages, or another look at those before the last. */
  #todo: 'pages' | 'checks' | null = null;
  #checked = 0;
  /** Its first pages were read in an earlier look. */
  #isCarried = false;
  #whole = false;

  constructor(ask: AskPage, kind: 'pulls' | 'runs', select: (row: JsonObject) => T | null) {
    this.#ask = ask;
    this.#kind = kind;
    this.#select = select;
  }

  async start({ etag, ms, reached }: GitHubStart): Promise<void> {
    const got = await this.#ask(1, etag, { ms });
    if (got.status === 304) this.#same = unchanged(got, etag);
    else if (reached === undefined || orderOf(rowsOf(got, this.#kind)) !== reached.pages[0]) this.#add(got);
    else this.#resume(got, reached);
  }

  /** What was read in this look. */
  get page(): GitHubPage<T> {
    if (this.#same) return this.#same;
    const notRequested = new Set(this.#passed);
    // If copies of a pull request disagree, the one with the direct request wins.
    for (const item of this.#items) notRequested.delete(item.id);
    return {
      items: this.#items,
      etag: this.#etag,
      more: !this.#whole,
      ...(this.#kind === 'pulls' && notRequested.size ? { notRequested: [...notRequested] } : {}),
    };
  }

  /** Whether another read can bring it further. */
  get next(): boolean {
    return this.#todo !== null;
  }

  /** From where another look can go on. Undefined: from the beginning. */
  get reached(): GitHubReached | undefined {
    if (this.#todo === null || this.#looks.length < 2) return undefined;
    return {
      pages: this.#looks.map((look) => look.order),
      rows: this.#pages.rows,
      total: this.#pages.total ?? null,
      checked: this.#todo === 'checks' ? this.#checked : null,
    };
  }

  /** The fewest reads that can see this list through. Without a count the next page may be the last one. */
  get needs(): number {
    const read = this.#looks.length;
    if (this.#todo !== 'pages') return this.#todo === null ? 0 : read - 1 - this.#checked;
    const { total } = this.#pages;
    if (total === undefined) return 1 + read;
    const all = Math.max(read + 1, Math.min(MOST_PAGES, Math.ceil(total / PER_PAGE)));
    return all - read + (this.#isCarried ? all - 1 : 0);
  }

  /** The most reads that it can take. */
  get most(): number {
    if (this.#todo !== 'pages' || this.#pages.total !== undefined) return this.needs;
    return MOST_PAGES - this.#looks.length + MOST_PAGES - 1;
  }

  /**
   * One more read. After the last page, the pages before it are looked at again: a list can lose a row there and
   * pull an unread one over the boundary, and nothing repeats then. Only pages that did not change show that this
   * did not happen. A count shows it as well, but only within one look.
   *
   * It is taken off the reads that are left, also when it fails.
   */
  async goOn(reads: GitHubReads): Promise<void> {
    const { signal } = reads;
    reads.left--;
    const before = this.#todo === 'checks' ? this.#looks[this.#checked] : undefined;
    if (before === undefined) {
      this.#add(await this.#ask(this.#looks.length + 1, null, { signal }));
      return;
    }
    const got = await this.#ask(this.#checked + 1, before.etag, { signal });
    if (got.status !== 304) {
      const again = rowsOf(got, this.#kind);
      if (orderOf(again) !== before.order) {
        this.#take(again.rows);
        this.#todo = null;
        return;
      }
    }
    this.#checked++;
    if (this.#checked < this.#looks.length - 1) return;
    this.#todo = null;
    this.#whole = true;
  }

  #resume(got: Got, { pages, rows, total, checked }: GitHubReached): void {
    this.#take(rowsOf(got, this.#kind).rows);
    this.#looks.push(...pages.map((order, i) => ({ etag: i === 0 ? tag(got.headers.etag) : null, order })));
    this.#pages = new Pages({ rows, total: total ?? undefined });
    this.#isCarried = true;
    this.#todo = checked === null ? 'pages' : 'checks';
    this.#checked = checked ?? 0;
  }

  #add(got: Got): void {
    const { rows, count, state } = this.#pages.read(got, this.#kind);
    this.#take(rows);
    const etag = tag(got.headers.etag);
    this.#looks.push({ etag, order: orderOf({ rows, count }) });
    const read = this.#looks.length;
    this.#whole = state === 'complete' && (read === 1 || (count !== undefined && !this.#isCarried));
    if (state === 'next') this.#todo = read < MOST_PAGES ? 'pages' : null;
    else this.#todo = state === 'complete' && !this.#whole ? 'checks' : null;
    // A full first page can stay byte-for-byte unchanged as a second page appears.
    this.#etag = read === 1 && this.#whole && rows.length < PER_PAGE ? etag : null;
  }

  #take(rows: readonly JsonObject[]): void {
    for (const row of rows) {
      const item = this.#select(row);
      if (item === null) this.#passed.add(id(row['id']));
      else this.#items.push(item);
    }
  }
}

/** Count raw rows before filtering. A moving boundary can repeat a row and hide another. */
class Pages {
  readonly #seen = new Set<number>();
  #total: number | undefined;
  #read: number;
  #unstable = false;

  /** `before`: what earlier looks counted. */
  constructor(before: { rows: number; total: number | undefined } = { rows: 0, total: undefined }) {
    this.#read = before.rows;
    this.#total = before.total;
  }

  /** How many rows the list has, where GitHub says so. */
  get total(): number | undefined {
    return this.#total;
  }
  get rows(): number {
    return this.#read;
  }

  read(got: Got, kind: Kind): Rows & { state: PageState } {
    const { rows, count } = rowsOf(got, kind);
    const ids = rows.map((row) => id(row['id']));
    if (this.#read && (this.#total !== count || ids.some((value) => this.#seen.has(value))))
      this.#unstable = true;
    this.#total = count;
    this.#read += rows.length;
    for (const value of ids) this.#seen.add(value);

    // Only the relation matters. The server never chooses the destination or query parameters.
    const link = got.headers['link'];
    const next = /\brel\s*=\s*"?next\b/i.test(Array.isArray(link) ? link.join(',') : (link ?? ''));
    if (next || (count !== undefined && count > this.#read))
      return { rows, count, state: rows.length ? 'next' : 'gap' };
    const complete = count === undefined ? kind !== 'success' : count === this.#read;
    return { rows, count, state: complete && !this.#unstable ? 'complete' : 'gap' };
  }
}

interface Rows {
  rows: JsonObject[];
  count: number | undefined;
}
function rowsOf(got: Got, kind: Kind): Rows {
  const body = jsonOf(got.body);
  const runs = kind === 'pulls' ? undefined : record(body);
  const rows = page(runs ? runs['workflow_runs'] : body);
  const count = runs?.['total_count'];
  if (count !== undefined && (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0))
    throw unreadable();
  return { rows, count };
}
/**
 * Which rows a page held, in order, and how many the list had. The time tells a row that left and came back from one
 * that stayed. A digest, so that a saved position can hold it.
 */
function orderOf({ rows, count }: Rows): string {
  const order = rows.map((row) => [id(row['id']), row['updated_at'] ?? null]);
  return sha256Hex(JSON.stringify([count ?? null, order])).slice(0, 32);
}

const unreadable = (): XinuError => new XinuError('provider_error', 'GitHub gave an unreadable answer');
function record(v: Json | undefined): JsonObject {
  if (!isObject(v)) throw unreadable();
  return v;
}
function page(v: Json | undefined, most = PER_PAGE): JsonObject[] {
  if (!Array.isArray(v) || v.length > most) throw unreadable();
  return v.map(record);
}
function id(v: Json | undefined): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw unreadable();
  return v;
}
function idOf(v: Json | undefined): number | null {
  return v === null || v === undefined ? null : id(record(v)['id']);
}
/** It goes into an address, so it is nothing but a digest. */
function sha(v: Json | undefined): string {
  if (typeof v !== 'string' || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(v)) throw unreadable();
  return v;
}
function branch(v: Json | undefined): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 1024) throw unreadable();
  return v;
}
