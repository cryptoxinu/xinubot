import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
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
export interface GitHubReached {
  /** Of each page that was read, in order. */
  pages: string[];
  rows: number;
  total: number | null;
  /** So many of the pages were found unchanged after the last one was read. Null: that one is still to come. */
  checked: number | null;
}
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

/** A connection of its own. No general address, method, next-page link or redirect goes through this client. */
export class GitHubClient {
  readonly #http: Pick<Http, 'ask'>;
  readonly #clock: Clock;
  readonly #repos: ReadonlySet<string>;

  /** At sign-in the owner alone can be read, before any repositories have been chosen. */
  constructor(o: { http: Pick<Http, 'ask'>; clock: Clock; repos: readonly string[] }) {
    if (o.repos.length > MOST_REPOS || !o.repos.every(validRepo))
      throw new XinuError('invalid_argument', 'give GitHub repository names as owner/repository');
    this.#repos = new Set(o.repos);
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

  /** Reads the first page only. The caller decides which lists go on. */
  async runs(
    c: Credentials,
    repo: string,
    status: GitHubFailure,
    from: GitHubStart = {},
  ): Promise<GitHubList<GitHubRun>> {
    if (status !== 'failure' && status !== 'timed_out')
      throw new XinuError('invalid_argument', 'only failed or timed out runs can be read');
    const path = `${this.#path(repo)}/actions/runs?status=${status}&per_page=${PER_PAGE}`;
    const list = new GitHubList(
      (n, last, bounds) => this.#get(c, numbered(path, n), last, bounds),
      'runs',
      (row) => (conclusion(row) === status ? runOf(row) : null),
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
    const path = `${this.#path(repo)}/pulls?state=open&sort=updated&direction=desc&per_page=${PER_PAGE}`;
    const list = new GitHubList(
      (n, last, bounds) => this.#get(c, numbered(path, n), last, bounds),
      'pulls',
      (row) => reviewOf(row, ownerId),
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
  async #get(c: Credentials, path: string, etag?: string | null, bounds: Bounds = {}): Promise<Got> {
    const own = c.signal ?? new AbortController().signal;
    const signal = bounds.signal ? AbortSignal.any([own, bounds.signal]) : own;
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
      totalMs: Math.min(ANSWER_MS, bounds.ms ?? ANSWER_MS),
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
    ...createdOf(row),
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
    ...createdOf(row),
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
