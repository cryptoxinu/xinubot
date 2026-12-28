import type { Json, Labels } from '@xinu/proto';
import { during } from '../../connections/calls.ts';
import type { Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { NOTICE_RUNS, type Trigger, isNoticeRuns } from '../../scheduler/automation.ts';
import type { StillTrue } from '../../scheduler/registries.ts';
import type { Confirmed, TriggerSource, Watch } from '../../scheduler/triggers/port.ts';
import { openKeys } from '../../scheduler/occurrences.ts';
import { prefixOf } from '../../scheduler/triggers/kinds.ts';
import { findWatched, placeOf } from '../../scheduler/triggers/rows.ts';
import type { Store } from '../../store/index.ts';
import type { GitHubClient } from './client.ts';
import { type GitHubTurn, firingOf, type githubConfirm, githubOpen, githubRecheck } from './confirm.ts';
import { githubPoll } from './poll.ts';
import type { GitHubDetails } from './reader.ts';
import { type GitHubChoices, type GitHubSelection, githubSelection } from './selection.ts';
import { type Open, withdraw } from './watcher-state.ts';
import { type GitHubLook, type GitHubWatch, githubCarry } from './watcher.ts';

type ByEvent = Extract<Trigger, { kind: 'event_source' }>;
export type GitHubEventWatch = Watch<ByEvent>;

export interface GitHubParams {
  account: string;
  repos: readonly string[];
  what: GitHubWatch['what'];
  everyonesChecks?: true;
}

export interface GitHubAccess {
  client: GitHubClient;
  credentials: Credentials;
  owner: GitHubWatch['owner'];
  repos: GitHubWatch['repos'];
}

export interface GitHubSourceParts {
  clock: Clock;
  store: () => Pick<Store, 'readTx'>;
  /** Lend the notices account to this exact watch for the call alone, with its owner and signed metadata. */
  account<T>(
    params: GitHubParams,
    w: GitHubEventWatch,
    signal: AbortSignal,
    use: (access: GitHubAccess) => Promise<T>,
  ): Promise<T>;
  confirm: typeof githubConfirm;
  /** What the run is given of the firings that go on. Left out: only which they are. */
  read?(
    client: GitHubClient,
    c: Credentials,
    watch: GitHubWatch,
    keys: readonly string[],
    ms: number,
  ): Promise<GitHubDetails>;
  /** Which repositories the names stand for, read before the owner is shown them. */
  select?(
    params: GitHubParams,
    space: string,
    signal: AbortSignal,
    choices: GitHubChoices,
  ): Promise<{ selection: GitHubSelection; recheck: (r: Reader) => void }>;
}

/** The scheduler waits half a minute for the whole answer. What was read by then goes along. */
const READ_UNTIL_MS = 26_000;
const LEAST_READ_MS = 2000;

interface GitHubSource extends TriggerSource<ByEvent> {
  poll(w: GitHubEventWatch, state: Json, signal: AbortSignal): Promise<GitHubLook>;
  confirm(w: GitHubEventWatch, keys: readonly string[], signal: AbortSignal): Promise<Confirmed>;
  recheck(r: Reader, w: GitHubEventWatch, keys: readonly string[], when: 'start' | 'delivery'): StillTrue;
}

/** Read the checkpoint of this member, never an in-flight poll or its validator cache. */
function positionOf(r: Reader, w: GitHubEventWatch, account: string): Json {
  const row = findWatched(r, w);
  if (row?.source !== 'registered:github' || row.accountId !== account || row.state === null) return null;
  const checkpoint = JSON.parse(row.state) as { position?: Json } | null;
  return checkpoint?.position ?? null;
}

/** The requests whose firings of this member wait or run. */
function openOf(r: Reader, w: GitHubEventWatch, account: string): Open {
  const prefix = prefixOf(w.a.trigger, w.member);
  const own = openKeys(r, w).filter((key) => key.startsWith(prefix));
  return githubOpen(
    account,
    own.map((key) => key.slice(prefix.length)),
  );
}

function refuse(field: string, message: string): never {
  throw new XinuError('invalid_argument', message, { field: 'trigger.source' + field });
}

/** Of a saved trigger: what the author chose, with what the daemon looked up for it before the signature. */
export function githubParams({ source, filter }: ByEvent): GitHubParams & { selection: GitHubSelection } {
  if (source.type !== 'registered' || source.name !== 'github') refuse('', 'choose GitHub notices');
  if (filter?.length)
    throw new XinuError('invalid_argument', 'choose GitHub events in what', { field: 'trigger.filter' });
  const { account, repos, what } = source.params;
  if (Object.keys(source.params).some((k) => !['account', 'repos', 'what', 'selection'].includes(k)))
    refuse('.params', 'give only account, repos and what');
  if (typeof account !== 'string' || !account.trim() || account.length > 64)
    refuse('.params.account', 'choose a GitHub notices account');
  if (
    !Array.isArray(repos) ||
    !repos.length ||
    repos.length > 20 ||
    !repos.every(
      (r): r is string =>
        typeof r === 'string' && /^[\w-]{1,39}\/[\w.-]{1,100}$/.test(r) && !/\/\.+$/.test(r),
    ) ||
    new Set(repos.map((r) => r.toLowerCase())).size !== repos.length
  )
    refuse('.params.repos', 'choose 1 to 20 different repositories as owner/repository');
  const events = Array.isArray(what) ? what : [what];
  if (
    !events.length ||
    events.length > 2 ||
    !events.every((e) => e === 'check_failed' || e === 'review_asked') ||
    new Set(events).size !== events.length
  )
    refuse('.params.what', 'choose check_failed, review_asked or both');
  const selection = githubSelection(source.params['selection']);
  if (
    Object.keys(selection.repos).length !== repos.length ||
    !repos.every((name) => Object.hasOwn(selection.repos, name))
  )
    refuse('.params.selection', 'the repositories that were looked up are not the chosen ones');
  const { everyonesChecks } = selection;
  return { account, repos, what: events, selection, ...(everyonesChecks ? { everyonesChecks } : {}) };
}

/** An arming never fails for what the first look will say. */
function readable(trigger: ByEvent): ReturnType<typeof githubParams> | null {
  try {
    return githubParams(trigger);
  } catch (error) {
    if (error instanceof XinuError) return null;
    throw error;
  }
}

/** An account may know more repositories than this automation is allowed to read. */
function selected(params: GitHubParams, space: string, access: GitHubAccess): GitHubWatch {
  const repos: Record<string, GitHubWatch['repos'][string]> = {};
  const ids = new Set<number>();
  for (const name of params.repos) {
    const repo = access.repos[name];
    if (!repo || ids.has(repo.id))
      throw new XinuError('policy_blocked', 'the chosen GitHub repositories could not be identified');
    ids.add(repo.id);
    repos[name] = repo;
  }
  const { account, what, everyonesChecks } = params;
  return {
    account,
    space,
    owner: access.owner,
    repos,
    what,
    ...(everyonesChecks ? { everyonesChecks } : {}),
  };
}

/** Polling and confirmation each borrow the current sign-in. */
export function githubSource(parts: GitHubSourceParts): GitHubSource {
  const poll = githubPoll();
  const turns = new Map<string, GitHubTurn>();
  async function using<T>(
    w: GitHubEventWatch,
    signal: AbortSignal,
    use: (access: GitHubAccess, watch: GitHubWatch) => Promise<T>,
  ): Promise<T> {
    const params = githubParams(w.trigger);
    signal.throwIfAborted();
    return parts.account(params, w, signal, async (access) => {
      const { credentials } = access;
      const end = credentials.signal ? AbortSignal.any([signal, credentials.signal]) : signal;
      end.throwIfAborted();
      const watch = selected(params, w.space, access);
      const answer = await use(
        { ...access, repos: watch.repos, credentials: during(end, credentials) },
        watch,
      );
      end.throwIfAborted();
      return answer;
    });
  }
  return {
    everyMinutes: () => 5,
    async prepare({ source }, space, signal) {
      if (parts.select === undefined) throw new XinuError('unsupported', 'GitHub notices are switched off');
      if (source.type !== 'registered') refuse('', 'choose GitHub notices');
      const { selection: before, maxRunsPerDay, everyonesChecks, ...params } = source.params;
      // Of what was looked up before only the owner's choices count. Which repositories there are is read again.
      const kept = typeof before === 'object' && !Array.isArray(before) ? before : null;
      const runs = maxRunsPerDay ?? kept?.['maxRunsPerDay'];
      const everyones = everyonesChecks ?? kept?.['everyonesChecks'];
      if (runs !== undefined && !isNoticeRuns(runs))
        refuse('.params.maxRunsPerDay', `choose 1 to ${NOTICE_RUNS.most} runs a day`);
      if (everyones !== undefined && typeof everyones !== 'boolean')
        refuse('.params.everyonesChecks', 'say true or false');
      const { selection, recheck } = await parts.select(params as unknown as GitHubParams, space, signal, {
        ...(runs === undefined ? {} : { maxRunsPerDay: runs }),
        ...(everyones === true ? { everyonesChecks: true } : {}),
      });
      return { params: { ...params, selection }, recheck };
    },
    describe(_, trigger) {
      const signed = readable(trigger);
      if (signed === null) return 'when GitHub has a notice';
      const { repos, what, everyonesChecks, selection } = signed;
      const checks = everyonesChecks
        ? 'when a check fails on any branch'
        : 'when a check of yours fails, or one on the default branch';
      const events = [
        ...(what.includes('check_failed') ? [checks] : []),
        ...(what.includes('review_asked') ? ['when somebody inside asks for your review'] : []),
      ];
      const { maxRunsPerDay: n } = selection;
      const given = `${what.includes('check_failed') ? 'the end of the log and ' : ''}the change`;
      return `${events.join(', or ')}, in ${repos.join(', ')}. GitHub is asked every 5 minutes, and of each of its lists the newest 1,000 are seen. A model looks at most ${n === 1 ? 'once' : `${n} times`} a day, and is given ${given}`;
    },
    check(_, w) {
      githubParams(w.trigger);
    },
    /** In the form of a checkpoint of the poll, with nothing in it but the marks. */
    carry(r, w, state) {
      const signed = readable(w.trigger);
      if (signed === null) return null;
      const { account, selection } = signed;
      const before = (state as { position?: Json } | null)?.position ?? null;
      const { ownerId, repos } = selection;
      const position = githubCarry(before, { account, owner: { id: ownerId }, repos }, openOf(r, w, account));
      return position === null ? null : { position, retry: {} };
    },
    poll(w, state, signal) {
      const { clock } = parts;
      const began = clock.elapsed();
      return using(w, signal, (access, watch) => {
        const open = parts.store().readTx((r) => openOf(r, w, watch.account));
        return poll(w, access, { ...watch, open }, state, clock.now(), clock.elapsed() - began);
      });
    },
    confirm(w, keys, signal) {
      const began = parts.clock.elapsed();
      return using(w, signal, async ({ client, credentials }, watch) => {
        const position = parts.store().readTx((r) => positionOf(r, w, watch.account));
        const place = placeOf(w);
        const turn = turns.get(place) ?? {};
        turns.set(place, turn);
        const { clock } = parts;
        const answer = await parts.confirm(client, credentials, watch, keys, position, clock, turn);
        const { withdrawn, ...still } = answer;
        const found: Confirmed =
          withdrawn === undefined
            ? still
            : {
                ...still,
                learned: (state) => {
                  const checkpoint = state as { position?: Json };
                  return {
                    ...checkpoint,
                    position: withdraw(checkpoint.position ?? null, watch.account, withdrawn),
                  };
                },
              };
        const ms = READ_UNTIL_MS - (parts.clock.elapsed() - began);
        if (parts.read === undefined || found.keys.length === 0 || ms < LEAST_READ_MS) return found;
        const as = await parts.read(client, credentials, watch, found.keys, ms);
        const labels: Labels = {
          ...{ spaces: [w.space], private: true, untrusted: true, privateSources: [watch.account] },
        };
        return { ...found, as, labels };
      });
    },
    /** Made of the signed names and of numbers alone. */
    names(_, w, keys) {
      const signed = readable(w.trigger);
      if (signed === null) return [];
      const repos = Object.entries(signed.selection.repos);
      return keys.flatMap((key) => {
        const firing = firingOf(signed.account, key);
        const name = repos.find(([, repo]) => repo.id === firing?.repo)?.[0];
        if (firing === null || name === undefined) return [];
        return firing.kind === 'run'
          ? [`https://github.com/${name}/actions/runs/${firing.id}/attempts/${firing.attempt}`]
          : [`https://github.com/${name}/pull/${firing.number}`];
      });
    },
    recheck(r, w, keys) {
      const { account } = githubParams(w.trigger);
      return githubRecheck(positionOf(r, w, account), account, keys);
    },
  };
}
