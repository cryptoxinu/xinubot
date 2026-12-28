/** Runs `gh` with these arguments and gives what it prints. What is secret goes in through `input` alone. */
export type Gh = (args: readonly string[], input?: string) => string;

/** From where a job may use the secrets of an environment. */
export interface Rule {
  name: string;
  type: 'branch' | 'tag';
}
/**
 * `wait`: minutes before a job starts even when it was approved. GitHub writes to the reviewer when a run asks, so there
 * is time to stop one that the owner did not start. It is a delay and no lock: whoever works with the owner's own login
 * may approve a run and may change these settings, and GitHub has nothing against that. Only a login of their own does.
 */
export interface Room extends Rule {
  wait: number;
  /** Its approval is all that it is for, so a secret in it would be one that nobody needs there. */
  isBare?: boolean;
}
export const ENVIRONMENTS: Readonly<Record<string, Room>> = {
  live: { name: 'main', type: 'branch', wait: 10 },
  testflight: { name: 'main', type: 'branch', wait: 10 },
  release: { name: 'mac-v*', type: 'tag', wait: 30 },
  // The word that offers a finished release to the Macs that have the app (R-566). It has waited in `release` already.
  offer: { name: 'mac-v*', type: 'tag', wait: 0, isBare: true },
};
/** How the draft of a version is called that the owner has let go of. `pnpm release anew` writes it, and nobody offers one. */
export const endedName = (version: string): string => `Xinu Host ${version} (let go of, offered to nobody)`;

/** What goes into each environment, by the name of the secret. */
export type Rooms = Record<string, Record<string, string>>;

/** GitHub Actions itself, so that no other app can report a check of the same name. */
const ACTIONS = 15368;
/** The number that GitHub gives to the role of an administrator of a repository. */
const ADMINISTRATOR = 5;
export const RULESETS = [
  {
    ...{ name: 'Xinu Bot main', target: 'branch', enforcement: 'active', bypass_actors: [] },
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      {
        type: 'pull_request',
        parameters: {
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: false,
        },
      },
      {
        type: 'required_status_checks',
        parameters: {
          strict_required_status_checks_policy: false,
          required_status_checks: ['ci', 'mac'].map((context) => ({ context, integration_id: ACTIONS })),
        },
      },
    ],
  },
  {
    ...{ name: 'Xinu Bot mac releases', target: 'tag', enforcement: 'active' },
    bypass_actors: [{ actor_id: ADMINISTRATOR, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
    conditions: { ref_name: { include: ['refs/tags/mac-v*'], exclude: [] } },
    rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }, { type: 'non_fast_forward' }],
  },
] as const;

const STRANGERS = { approval_policy: 'all_external_contributors' };

/** Whether everything that is wanted is there too. GitHub adds words of its own; a list has to be the same. */
export function holds(there: unknown, wanted: unknown): boolean {
  if (Array.isArray(wanted))
    return (
      Array.isArray(there) &&
      there.length === wanted.length &&
      wanted.every((w) => there.some((x) => holds(x, w)))
    );
  if (typeof wanted === 'object' && wanted !== null)
    return (
      typeof there === 'object' &&
      there !== null &&
      Object.entries(wanted).every(([k, w]) => holds((there as Record<string, unknown>)[k], w))
    );
  return there === wanted;
}

const content = (r: object): object => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'name'));

interface Environment {
  can_admins_bypass?: boolean;
  deployment_branch_policy?: { custom_branch_policies?: boolean } | null;
  protection_rules?: { type: string; wait_timer?: number; reviewers?: { reviewer: { id: number } }[] }[];
}

export class GitHub {
  readonly #gh: Gh;
  readonly repository: string;
  readonly #me: number;

  /** `repository` is the one that the owner was told; another one is never touched. */
  constructor(gh: Gh, repository: string) {
    this.#gh = gh;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error(`"${repository}" is no repository`);
    const { full_name: name, permissions } = this.#get<{
      full_name: string;
      permissions?: { admin?: boolean };
    }>(`repos/${repository}`);
    // GitHub follows a repository that was given another name.
    if (name.toLowerCase() !== repository.toLowerCase())
      throw new Error(`GitHub knows ${repository} as ${name} now. Nothing was made`);
    if (permissions?.admin !== true)
      throw new Error(
        `The account that gh uses may not change the settings of ${name}. Sign in: gh auth login`,
      );
    this.repository = name;
    this.#me = this.#get<{ id: number }>('user').id;
  }

  #get<T>(path: string): T {
    return JSON.parse(this.#gh(['api', path])) as T;
  }
  #send(method: 'PUT' | 'POST', path: string, body: object): void {
    this.#gh(['api', '--method', method, path, '--input', '-'], JSON.stringify(body));
  }

  /**
   * An environment that this person has to open for each run, and only for one branch or tag. It is read back before any
   * secret goes in: that administrators cannot pass by is in no description of GitHub's API, and only found to work.
   */
  protect(name: string, { wait, isBare = false, ...rule }: Room): void {
    const at = `repos/${this.repository}/environments/${name}`;
    this.#send('PUT', at, {
      ...{ wait_timer: wait, prevent_self_review: false, can_admins_bypass: false },
      reviewers: [{ type: 'User', id: this.#me }],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    });
    const policies = (): Rule[] =>
      this.#get<{ branch_policies: Rule[] }>(`${at}/deployment-branch-policies`).branch_policies;
    if (policies().length === 0) this.#send('POST', `${at}/deployment-branch-policies`, rule);
    const now = this.#get<Environment>(at);
    const [only, ...more] = policies();
    // Without a wait GitHub names no timer.
    const rules = now.protection_rules ?? [];
    const reviewers = rules.find((r) => r.type === 'required_reviewers')?.reviewers ?? [];
    const ok =
      now.can_admins_bypass === false &&
      now.deployment_branch_policy?.custom_branch_policies === true &&
      (rules.find((r) => r.type === 'wait_timer')?.wait_timer ?? 0) === wait &&
      reviewers.some((r) => r.reviewer.id === this.#me) &&
      only?.name === rule.name &&
      (only.type ?? 'branch') === rule.type &&
      more.length === 0;
    if (!ok) throw new Error(`The environment "${name}" on GitHub is not locked as it has to be`);
    if (isBare && this.#secretsOf(name).size > 0)
      throw new Error(`The environment "${name}" on GitHub holds a secret, and none belongs there`);
  }

  /**
   * How these environments and the rules are now, for the check of a release. Of a reviewer only the number goes along, and
   * of a rule only what it does.
   */
  seen(rooms: readonly string[]): { environments: Record<string, object>; rulesets: object[] } {
    const at = `repos/${this.repository}`;
    const environments = rooms.map((name) => {
      const room = this.#get<Environment>(`${at}/environments/${name}`);
      const { branch_policies } = this.#get<{ branch_policies: Rule[] }>(
        `${at}/environments/${name}/deployment-branch-policies`,
      );
      const rules = (room.protection_rules ?? []).map(({ type, wait_timer, reviewers }) => ({
        type,
        ...(wait_timer === undefined ? {} : { wait_timer }),
        ...(reviewers === undefined
          ? {}
          : { reviewers: reviewers.map((r) => ({ reviewer: { id: r.reviewer.id } })) }),
      }));
      return [
        name,
        {
          can_admins_bypass: room.can_admins_bypass,
          deployment_branch_policy: room.deployment_branch_policy,
          protection_rules: rules,
          branch_policies: branch_policies.map((p) => ({ name: p.name, type: p.type })),
        },
      ] as const;
    });
    const rulesets = this.#get<{ id: number }[]>(`${at}/rulesets`)
      .map(({ id }) => this.#get<Record<string, unknown>>(`${at}/rulesets/${id}`))
      .map(({ name, target, enforcement, bypass_actors, conditions, rules }) => ({
        ...{ name, target, enforcement, bypass_actors, conditions, rules },
      }));
    return { environments: Object.fromEntries(environments), rulesets };
  }

  /** Adds what no rule there says already, whatever its name, and leaves those that are there. All is read back. */
  rules(): void {
    const at = `repos/${this.repository}/rulesets`;
    // The list says only their names.
    const there = (): object[] =>
      this.#get<{ id: number }[]>(at).map(({ id }) => this.#get<object>(`${at}/${id}`));
    const missing = (all: object[]) => RULESETS.filter((r) => !all.some((x) => holds(x, content(r))));
    const before = there();
    for (const r of missing(before)) {
      if (before.some((x) => holds(x, { name: r.name })))
        throw new Error(`The rule "${r.name}" on GitHub was made weaker. Look at it under Settings, Rules`);
      this.#send('POST', at, r);
    }
    if (missing(there()).length > 0)
      throw new Error('GitHub did not take the rules for "main" and the releases');
  }

  /**
   * A run for a request from outside waits for the owner's word, always. By itself GitHub asks only for somebody's first
   * one, and a run brings the workflows of whoever opened the request.
   */
  strangers(): void {
    const at = `repos/${this.repository}/actions/permissions/fork-pr-contributor-approval`;
    this.#send('PUT', at, STRANGERS);
    if (!holds(this.#get(at), STRANGERS))
      throw new Error('GitHub did not take it that every run from outside waits for your approval');
  }

  /** All rooms and rules, before the first secret goes in. */
  lock(): void {
    for (const [name, room] of Object.entries(ENVIRONMENTS)) this.protect(name, room);
    this.rules();
    this.strangers();
  }

  #secretsOf(environment: string): Map<string, string> {
    const args = ['--env', environment, '--repo', this.repository, '--json', 'name,updatedAt'];
    const all = JSON.parse(this.#gh(['secret', 'list', ...args])) as { name: string; updatedAt: string }[];
    return new Map(all.map((s) => [s.name, s.updatedAt]));
  }

  has(room: string, name: string): boolean {
    return this.#secretsOf(room).has(name);
  }

  /**
   * Puts every secret into its room, and looks whether GitHub has each of them from just now. It shows no value to
   * anybody, so that is all that can be seen from outside; the first run in a room uses them.
   */
  fill(rooms: Rooms): number {
    let count = 0;
    for (const [room, secrets] of Object.entries(rooms)) {
      const before = this.#secretsOf(room);
      for (const [name, value] of Object.entries(secrets)) {
        if (value === '') throw new Error(`${name} is empty`);
        this.#gh(['secret', 'set', name, '--env', room, '--repo', this.repository], value);
      }
      const now = this.#secretsOf(room);
      const missing = Object.keys(secrets).filter(
        (name) => now.get(name) === undefined || now.get(name) === before.get(name),
      );
      if (missing.length > 0) throw new Error(`GitHub does not have ${missing.join(', ')} in "${room}"`);
      count += Object.keys(secrets).length;
    }
    return count;
  }
}
