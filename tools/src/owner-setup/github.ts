/** Runs `gh` with these arguments and gives what it prints. What is secret goes in through `input` alone. */
export type Gh = (args: readonly string[], input?: string) => string;

/** From where a job may use the secrets of an environment. */
export interface Rule {
  name: string;
  type: 'branch' | 'tag';
}
export const ENVIRONMENTS: Readonly<Record<string, Rule>> = {
  live: { name: 'main', type: 'branch' },
  testflight: { name: 'main', type: 'branch' },
  release: { name: 'mac-v*', type: 'tag' },
};

/** GitHub Actions itself, so that no other app can report a check of the same name. */
const ACTIONS = 15368;
/** The number that GitHub gives to the role of an administrator of a repository. */
const ADMINISTRATOR = 5;
export const RULESETS = [
  {
    ...{ name: 'main', target: 'branch', enforcement: 'active', bypass_actors: [] },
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
    ...{ name: 'mac releases', target: 'tag', enforcement: 'active' },
    bypass_actors: [{ actor_id: ADMINISTRATOR, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
    conditions: { ref_name: { include: ['refs/tags/mac-v*'], exclude: [] } },
    rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }, { type: 'non_fast_forward' }],
  },
] as const;

interface Environment {
  can_admins_bypass?: boolean;
  deployment_branch_policy?: { custom_branch_policies?: boolean } | null;
  protection_rules?: { type: string; reviewers?: { reviewer: { id: number } }[] }[];
}

export class GitHub {
  readonly #gh: Gh;
  readonly repository: string;
  readonly #me: number;

  constructor(gh: Gh) {
    this.#gh = gh;
    const { full_name: name, permissions } = this.#get<{
      full_name: string;
      permissions?: { admin?: boolean };
    }>('repos/{owner}/{repo}');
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
  protect(name: string, rule: Rule): void {
    const at = `repos/${this.repository}/environments/${name}`;
    this.#send('PUT', at, {
      ...{ wait_timer: 0, prevent_self_review: false, can_admins_bypass: false },
      reviewers: [{ type: 'User', id: this.#me }],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    });
    const policies = (): Rule[] =>
      this.#get<{ branch_policies: Rule[] }>(`${at}/deployment-branch-policies`).branch_policies;
    if (policies().length === 0) this.#send('POST', `${at}/deployment-branch-policies`, rule);
    const now = this.#get<Environment>(at);
    const [only, ...more] = policies();
    const reviewers = now.protection_rules?.find((r) => r.type === 'required_reviewers')?.reviewers ?? [];
    const ok =
      now.can_admins_bypass === false &&
      now.deployment_branch_policy?.custom_branch_policies === true &&
      reviewers.some((r) => r.reviewer.id === this.#me) &&
      only?.name === rule.name &&
      (only.type ?? 'branch') === rule.type &&
      more.length === 0;
    if (!ok) throw new Error(`The environment "${name}" on GitHub is not locked as it has to be`);
  }

  /** Adds the rules that are missing by name, and leaves those that are there. */
  rules(): void {
    const at = `repos/${this.repository}/rulesets`;
    const there = this.#get<{ name: string }[]>(at).map((r) => r.name);
    for (const r of RULESETS) if (!there.includes(r.name)) this.#send('POST', at, r);
  }

  secretsOf(environment: string): string[] {
    const args = ['secret', 'list', '--env', environment, '--repo', this.repository, '--json', 'name'];
    return (JSON.parse(this.#gh(args)) as { name: string }[]).map((s) => s.name);
  }
  secret(environment: string, name: string, value: string): void {
    if (value === '') throw new Error(`${name} is empty`);
    this.#gh(['secret', 'set', name, '--env', environment, '--repo', this.repository], value);
  }
}
