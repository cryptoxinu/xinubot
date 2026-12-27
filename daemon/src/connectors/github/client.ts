import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type Got, type Http, retryAfter } from '../../web/http.ts';
import { ProviderRefused, isObject, jsonOf, textIn } from '../shared/api-reader.ts';

const ORIGIN = 'https://api.github.com';
const ANSWER_MS = 30_000;
const MOST_BYTES = 16 * 1024 * 1024;
const PER_PAGE = 100;
const MOST_REPOS = 20;
const MOST_PAGES = 10;
const LISTS_PER_REPO = 3;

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
}
export interface GitHubFailedRun extends GitHubRun {
  runNumber: number;
  createdAt: string;
}
export interface GitHubReview {
  id: number;
  number: number;
  insider: boolean;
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

/** A connection of its own. No general address, method, next-page link or redirect goes through this client. */
export class GitHubClient {
  readonly #http: Pick<Http, 'ask'>;
  readonly #clock: Clock;
  readonly #repos: ReadonlySet<string>;
  #extraPages: number;

  /** At sign-in the owner alone can be read, before any repositories have been chosen. */
  constructor(o: { http: Pick<Http, 'ask'>; clock: Clock; repos: readonly string[] }) {
    if (o.repos.length > MOST_REPOS || !o.repos.every(validRepo))
      throw new XinuError('invalid_argument', 'give GitHub repository names as owner/repository');
    this.#repos = new Set(o.repos);
    // One client per look. Reserve every first page before spending any of the 60 reads on continuations.
    this.#extraPages = (MOST_REPOS - this.#repos.size) * LISTS_PER_REPO;
    this.#http = o.http;
    this.#clock = o.clock;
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

  async runs(
    c: Credentials,
    repo: string,
    status: GitHubFailure,
    etag?: string | null,
  ): Promise<GitHubPage<GitHubRun>> {
    if (status !== 'failure' && status !== 'timed_out')
      throw new XinuError('invalid_argument', 'only failed or timed out runs can be read');
    const path = `${this.#path(repo)}/actions/runs?status=${status}&per_page=${PER_PAGE}`;
    return this.#list(c, path, etag, 'runs', (row) => (conclusion(row) === status ? runOf(row) : null));
  }

  async reviews(
    c: Credentials,
    repo: string,
    ownerId: number,
    etag?: string | null,
  ): Promise<GitHubPage<GitHubReview>> {
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0)
      throw new XinuError('invalid_argument', 'give the id of the GitHub owner');
    const path = `${this.#path(repo)}/pulls?state=open&sort=updated&direction=desc&per_page=${PER_PAGE}`;
    const notRequested = new Set<number>();
    const result = await this.#list(c, path, etag, 'pulls', (row) => {
      const review = reviewOf(row, ownerId);
      if (!review) notRequested.add(id(row['id']));
      return review;
    });
    if (!result.items || !notRequested.size) return result;
    for (const item of result.items) notRequested.delete(item.id);
    return notRequested.size ? { ...result, notRequested: [...notRequested] } : result;
  }

  async #list<T>(
    c: Credentials,
    path: string,
    etag: string | null | undefined,
    kind: 'pulls' | 'runs',
    select: (row: JsonObject) => T | null,
  ): Promise<GitHubPage<T>> {
    const items: T[] = [];
    const pages = new Pages();
    for (let n = 1; ; n++) {
      const got = await this.#get(c, numbered(path, n), n === 1 ? etag : null);
      if (got.status === 304) return unchanged(got, etag);
      const { rows, state } = pages.read(got, kind);
      for (const row of rows) {
        const item = select(row);
        if (item !== null) items.push(item);
      }
      if (state !== 'next' || n === MOST_PAGES || this.#extraPages === 0) {
        // A full first page can stay byte-for-byte unchanged as a second page appears.
        const cacheable = n === 1 && state === 'complete' && rows.length < PER_PAGE;
        return { items, etag: cacheable ? tag(got.headers.etag) : null, more: state !== 'complete' };
      }
      this.#extraPages--;
    }
  }

  async review(
    c: Credentials,
    repo: string,
    pullNumber: number,
    ownerId: number,
  ): Promise<GitHubReview | null> {
    requireId(pullNumber);
    requireId(ownerId);
    const got = await this.#get(c, `${this.#path(repo)}/pulls/${pullNumber}`);
    return reviewOf(record(jsonOf(got.body)), ownerId);
  }

  async failedRun(c: Credentials, repo: string, runId: number): Promise<GitHubFailedRun | null> {
    requireId(runId);
    const got = await this.#get(c, `${this.#path(repo)}/actions/runs/${runId}`);
    const row = record(jsonOf(got.body));
    const result = conclusion(row);
    if (result !== 'failure' && result !== 'timed_out') return null;
    const createdAt = textIn(row, 'created_at');
    if (!validTime(createdAt)) throw unreadable();
    return { ...runOf(row), runNumber: id(row['run_number']), createdAt };
  }

  /** Include the same second, then order by workflow run number. */
  async hasLaterSuccess(c: Credentials, repo: string, run: GitHubFailedRun): Promise<boolean> {
    const { workflowId, createdAt } = run;
    requireId(workflowId);
    if (!validTime(createdAt)) throw new XinuError('invalid_argument', 'give the start of the GitHub run');
    const path = `${this.#path(repo)}/actions/workflows/${workflowId}/runs`;
    const since = encodeURIComponent(`>=${createdAt}`);
    let query = `${path}?status=success&created=${since}&per_page=${PER_PAGE}`;
    let pages = new Pages();
    let n = 1;
    for (let reads = 1; reads <= MOST_PAGES; reads++) {
      const { rows, state } = pages.read(await this.#get(c, numbered(query, n)), 'success');
      if (rows.some((row) => recovered(row, run))) return true;
      if (state === 'complete') return false;
      if (state === 'gap') break;
      if (reads === 1 && run.branch !== null) {
        // Restart at page one of this branch so unrelated traffic cannot crowd out its runs.
        query += '&' + new URLSearchParams({ branch: branch(run.branch) }).toString();
        pages = new Pages();
      } else n++;
    }
    // A partial answer cannot prove that the failure still stands.
    throw unreadable();
  }

  #path(repo: string): string {
    if (!this.#repos.has(repo)) throw new XinuError('policy_blocked', 'this repository was not chosen');
    return `/repos/${repo}`;
  }

  // ApiReader.json accepts objects only and does not expose 304 or the headers a watcher needs.
  async #get(c: Credentials, path: string, etag?: string | null): Promise<Got> {
    const signal = c.signal ?? new AbortController().signal;
    if (signal.aborted) throw new XinuError('paused', 'what used this account was ended');
    const token = c.entry('token')?.trim();
    if (!token) throw new ConnectionError('key_missing');
    if (!/^github_pat_\w{1,256}$/.test(token)) throw new ConnectionError('key_rejected');
    const previous = tag(etag);
    const got = await this.#http.ask({
      url: new URL(ORIGIN + path),
      method: 'GET',
      signal,
      asker: { credentialId: 'github-notices' },
      totalMs: ANSWER_MS,
      maxBytes: MOST_BYTES,
      wants: (status) => status === 200,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        ...(previous === null ? {} : { 'if-none-match': previous }),
      },
    });
    const { status, headers } = got;
    if (status === 200 || (status === 304 && previous !== null)) return got;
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
function runOf(row: JsonObject): GitHubRun {
  return {
    id: id(row['id']),
    attempt: id(row['run_attempt']),
    workflowId: id(row['workflow_id']),
    actorId: idOf(row['actor']),
    headRepoId: idOf(row['head_repository']),
    branch: row['head_branch'] === null ? null : branch(row['head_branch']),
  };
}
function recovered(row: JsonObject, run: GitHubFailedRun): boolean {
  if (conclusion(row) !== 'success') return false;
  const other = runOf(row);
  if (other.workflowId !== run.workflowId || other.headRepoId !== run.headRepoId) return false;
  // A rerun can finish between reads. Two absent branches never identify the same branch.
  if (other.id === run.id) return other.attempt >= run.attempt;
  return run.branch !== null && other.branch === run.branch && id(row['run_number']) > run.runNumber;
}
function reviewOf(row: JsonObject, ownerId: number): GitHubReview | null {
  if (row['state'] === 'closed') return null;
  const reviewers = row['requested_reviewers'];
  if (row['state'] !== 'open' || !Array.isArray(reviewers)) throw unreadable();
  const ids = reviewers.map((r) => id(record(r)['id']));
  if (!ids.includes(ownerId)) return null;
  return {
    id: id(row['id']),
    number: id(row['number']),
    insider: ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(textIn(row, 'author_association')),
  };
}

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

/** Count raw rows before filtering. A moving boundary can repeat a row and hide another. */
class Pages {
  readonly #seen = new Set<number>();
  #total: number | undefined;
  #read = 0;
  #unstable = false;

  read(
    got: Got,
    kind: 'pulls' | 'runs' | 'success',
  ): { rows: JsonObject[]; state: 'next' | 'gap' | 'complete' } {
    const body = jsonOf(got.body);
    const runs = kind === 'pulls' ? undefined : record(body);
    const rows = page(runs ? runs['workflow_runs'] : body);
    const count = runs?.['total_count'];
    if (count !== undefined && (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0))
      throw unreadable();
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
      return { rows, state: rows.length ? 'next' : 'gap' };
    const complete = count === undefined ? kind !== 'success' : count === this.#read;
    return { rows, state: complete && !this.#unstable ? 'complete' : 'gap' };
  }
}

const unreadable = (): XinuError => new XinuError('provider_error', 'GitHub gave an unreadable answer');
function record(v: Json | undefined): JsonObject {
  if (!isObject(v)) throw unreadable();
  return v;
}
function page(v: Json | undefined): JsonObject[] {
  if (!Array.isArray(v) || v.length > PER_PAGE) throw unreadable();
  return v.map(record);
}
function id(v: Json | undefined): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw unreadable();
  return v;
}
function idOf(v: Json | undefined): number | null {
  return v === null || v === undefined ? null : id(record(v)['id']);
}
function branch(v: Json | undefined): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 1024) throw unreadable();
  return v;
}
