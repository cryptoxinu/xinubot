import type { LeftOut } from '../../../daemon/src/connections/directory.ts';
import { ENVIRONMENTS, RULESETS } from '../../../tools/src/owner-setup/github.ts';
import type { ResolvedPackage } from '../../../tools/src/licences.ts';
import { parsed } from '../../../tools/src/workflows.ts';
import {
  APPS,
  type App,
  BUILDS,
  PERMISSIONS,
  PLACES,
  PROGRAMS,
  RIGHTS,
  STAND_INS,
  TRIES,
} from '../../update/evidence-lists.ts';

export const [TEAM, PREFIX] = ['ABCDE12345', 'org.example'];
export type Body = Record<string, unknown>;

/** What the checkout says of the release that is made up here. */
export interface About {
  commit: string;
  /** When its checks ran, as GitHub writes it. */
  ran: string;
  files: (app: App) => string[];
  packages: ResolvedPackage[];
  schemaVersion: number;
  services: { ids: string[]; leftOut: LeftOut[] };
  document: { address: string; sha256: string } | null;
  /** The text of release-mac.yml. */
  workflow: string;
}

export const run = (name: string, commit: string, ran: string, more: object = {}): object => ({
  ...{ name, head_sha: commit, status: 'completed', conclusion: 'success' },
  ...{ started_at: ran, app: { slug: 'github-actions' } },
  ...more,
});
const perApp = (of: (app: App) => object): object => Object.fromEntries(APPS.map((app) => [app, of(app)]));
const perProgram = (app: App, of: (id: string, rights: keyof typeof RIGHTS) => object): object =>
  Object.fromEntries(Object.entries(PROGRAMS[app]).map(([path, p]) => [path, of(p.id, p.rights)]));

interface Step {
  uses?: string;
  run?: string;
}
/** How the log of each job begins its steps, as a runner writes it. */
export function stepsOf(workflow: string, job: string): string[] {
  const { jobs } = parsed(workflow) as { jobs: Record<string, { steps: Step[] }> };
  return (jobs[job]?.steps ?? []).map((s) => s.uses ?? s.run?.split('\n')[0] ?? '');
}

/**
 * The jobs of `release-mac.yml` whose logs have to be clean. They stand here as words, so that a job that the check forgets
 * is missing here only when somebody has taken it out by hand.
 */
export const LOGS = [
  ...['host_app_build', 'mac_client_build', 'directory_probe', 'host_app_questions', 'host_app', 'publish'],
] as const;

/** The evidence of a release in which all is right, by its id. The head of each piece is not in it. */
export const evidenceOf = (o: About): Record<string, Body> => ({
  gates: { checks: { ci: [run('ci', o.commit, o.ran)], mac: [run('mac', o.commit, o.ran)] } },
  signature: {
    apps: perApp((app) => ({
      ...{ valid: 0, developerId: 0 },
      programs: perProgram(app, (id) => ({ identifier: `${PREFIX}.${id}`, team: TEAM, timestamp: true })),
    })),
  },
  'hardened-runtime': {
    apps: perApp((app) => ({ programs: perProgram(app, () => ({ flags: ['runtime'] })) })),
  },
  notarisation: { apps: perApp(() => ({ app: 0, image: 0 })) },
  ticket: { apps: perApp(() => ({ app: 0, image: 0 })) },
  entitlements: {
    team: TEAM,
    apps: perApp((app) => ({ programs: perProgram(app, (_, rights) => RIGHTS[rights](TEAM, PREFIX)) })),
  },
  'permission-texts': {
    apps: perApp((app) => ({ texts: Object.fromEntries(PERMISSIONS[app].map((k) => [k, 'Why.'])) })),
  },
  'stand-ins': {
    apps: perApp((app) => ({
      files: o.files(app),
      found: Object.fromEntries(
        Object.values(STAND_INS)
          .flat()
          .map((w) => [w, 0]),
      ),
    })),
  },
  'schema-version': { schemaVersion: o.schemaVersion },
  dependencies: { packages: o.packages },
  faults: { audit: { advisories: {} }, makers: { iroh: [], noq: [], 'iroh-ffi': [] } },
  leaks: { apps: perApp((app) => ({ files: o.files(app), findings: 0 })) },
  logs: {
    logs: Object.fromEntries(
      LOGS.map((job) => [job, { steps: stepsOf(o.workflow, job), ended: true, findings: 0 }]),
    ),
  },
  directory: { rows: o.services.ids.map((id) => ({ id, faults: [] })), leftOut: o.services.leftOut },
  'client-document': o.document ?? { address: null, sha256: null },
  rooms: {
    environments: Object.fromEntries(
      ['release', 'offer', 'testflight'].map((name) => [
        name,
        {
          can_admins_bypass: false,
          deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
          protection_rules: [
            { type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { id: 1 } }] },
            { type: 'wait_timer', wait_timer: ENVIRONMENTS[name]?.wait },
          ],
          branch_policies: [{ name: ENVIRONMENTS[name]?.name, type: ENVIRONMENTS[name]?.type }],
        },
      ]),
    ),
    rulesets: structuredClone(RULESETS),
  },
  st69: {
    refused: [`${PREFIX}.host`, `${PREFIX}.client`],
    runs: APPS.flatMap((app) =>
      PLACES.flatMap((place) =>
        BUILDS.map((build) => ({ app, place, build, tries: [...TRIES], posted: 0, seen: 0, signed: 0 })),
      ),
    ),
  },
});
