/**
 * The release checks (lane L33, rule 19), all of them and without a network. `scripts/release-check.sh` starts it:
 *
 *   scripts/release-check.sh <files of the release> <evidence> <tag> <commit> <owner/name>
 *
 * It prints one line for each requirement: `pass`, `FAIL` when the evidence speaks against the release, and `NOT PROVEN`
 * when there is none that counts. It ends with 0 only when every line says `pass`. It signs, publishes and asks nothing.
 *
 * The evidence of a requirement is `<its id>.json` in the folder of the evidence. Whoever makes it writes down what was
 * seen, never "passed". Each file has these fields, and those that stand at its requirement below:
 *
 *   v: 1, tag, commit, made: "2027-01-02T03:04:05Z", images: { host, client } with the SHA-256 of both images
 *
 * It proves what its maker saw and not who the maker was. So only the run that signed the release may hand it over, and the
 * owner what was tried by hand.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { systemClock } from '../../daemon/src/clock.ts';
import { isRepository } from '../../daemon/src/update/fetch.ts';
import type { ProvenanceCheck } from '../../daemon/src/update/provenance.ts';
import { isVersion } from '../../daemon/src/update/versions.ts';
import { scanText } from '../../tools/src/leaks.ts';
import { isMain } from '../../tools/src/lib.ts';
import { type ResolvedPackage, checkLicences } from '../../tools/src/licences.ts';
import { ENVIRONMENTS, RULESETS, holds } from '../../tools/src/owner-setup/github.ts';
import { checkAudit, checkRelay } from '../../tools/src/vulns.ts';
import { checkWorkflow, parsed } from '../../tools/src/workflows.ts';
import {
  APPS,
  APP_NAMES,
  type App,
  BUILDS,
  LOGS,
  PERMISSIONS,
  PLACES,
  PROGRAMS,
  type Program,
  RIGHTS,
  STAND_INS,
  TRIES,
} from './evidence-lists.ts';
import {
  type About,
  DAY,
  type Fields,
  Refused,
  Unproven,
  WEEK,
  countOf,
  fieldsOf,
  flagOf,
  listOf,
  oneOf,
  readRecord,
  textOf,
  textOrNull,
  timeOf,
} from './evidence-record.ts';
import { FLOWS, type Flow, type Tree, ourTree } from './evidence-tree.ts';
import { type CheckRun, GATES, type Line, UNKNOWN, checkBuild, gateWrong } from './release-check.ts';

export interface Given {
  /** The files as `host_app` lays them. */
  release: string;
  evidence: string;
  repository: string;
  tag: string;
  commit: string;
  now: number;
  tree?: Tree;
  proves?: ProvenanceCheck;
}
export interface Result {
  id: string;
  what: string;
  state: 'pass' | 'FAIL' | 'NOT PROVEN';
  why?: string;
}

interface Case {
  commit: string;
  now: number;
  tree: Tree;
  record: (id: string, mostAge?: number) => Fields;
  entry: (app: App) => Fields;
  /** A line of `release-check.ts`, once the files that it reads are there. */
  build: (at: 0 | 1 | 2, ...files: string[]) => Promise<void>;
}
interface Requirement {
  id: string;
  what: string;
  /** Throws `Refused` or `Unproven`. Whatever else it throws is no proof either. */
  look: (c: Case, id: string) => void | Promise<void>;
}

const same = (a: readonly string[], b: readonly string[]): boolean =>
  isDeepStrictEqual([...a].sort(), [...b].sort());
const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** The part of both apps in a piece of evidence. */
const ofApps = (record: Fields): [App, Fields][] => {
  const apps = fieldsOf(record['apps']);
  return APPS.map((app) => [app, fieldsOf(apps[app])]);
};
/** How a program of macOS ended that looked at the app. Only 0 is good. */
function ended(v: unknown, why: string): void {
  if (countOf(v) !== 0) throw new Refused(why);
}
/** What was seen of each program that is signed by itself. All of them have to be there, and nothing else. */
function programsOf(app: App, given: Fields): [string, Program, Fields][] {
  const seen = fieldsOf(given['programs']);
  const known = PROGRAMS[app];
  if (Object.keys(seen).some((path) => !Object.hasOwn(known, path)))
    throw new Refused(`${APP_NAMES[app]} holds a program that nobody knows`);
  return Object.entries(known).map(([path, program]) => {
    if (!Object.hasOwn(seen, path)) throw new Unproven(`nobody looked at ${path} of ${APP_NAMES[app]}`);
    return [path, program, fieldsOf(seen[path])];
  });
}
function prefixOf(c: Case): string {
  const id = textOf(c.entry('host')['bundleId']);
  const prefix = id.slice(0, -'.host'.length);
  if (!id.endsWith('.host') || c.entry('client')['bundleId'] !== `${prefix}.client`)
    throw new Refused('release.json does not name the two apps of one builder');
  return prefix;
}
function teamOf(v: unknown): string {
  const team = textOf(v);
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Refused('it names no team of Apple');
  return team;
}

/** { checks: { ci, mac } }: each the `check_runs` that GitHub gives for the commit, as they came. */
async function gates(c: Case, id: string): Promise<void> {
  const checks = fieldsOf(c.record(id)['checks']);
  for (const gate of GATES) {
    const runs = listOf(checks[gate]).map((v): CheckRun => {
      const run = fieldsOf(v);
      if (run['name'] !== gate || run['head_sha'] !== c.commit)
        throw new Refused(`a run that stands under "${gate}" is of another check or commit`);
      if (run['started_at'] !== null) timeOf(run['started_at']);
      return {
        status: textOf(run['status']),
        conclusion: textOrNull(run['conclusion']),
        started_at: textOrNull(run['started_at']),
        app: run['app'] === null ? null : { slug: textOf(fieldsOf(run['app'])['slug']) },
      };
    });
    const wrong = await gateWrong({ runsOf: () => Promise.resolve(runs) }, gate);
    if (wrong !== undefined) throw new Refused(`"${gate}": ${wrong}`);
  }
}

/**
 * { apps: { host, client } }, each { valid, developerId, programs: { <path>: { identifier, team, timestamp } } }.
 * `valid` is how `codesign --verify --strict --deep` ended, and `developerId` the same with the requirement of
 * `verify-release.sh`, which names the team of the builder.
 */
function signature(c: Case, id: string): void {
  const prefix = prefixOf(c);
  const teams = new Set<string>();
  for (const [app, given] of ofApps(c.record(id))) {
    const name = APP_NAMES[app];
    ended(given['valid'], `${name} is not signed, or it was changed`);
    ended(given['developerId'], `${name} is not signed by the builder for release`);
    for (const [path, program, seen] of programsOf(app, given)) {
      teams.add(teamOf(seen['team']));
      if (seen['identifier'] !== `${prefix}.${program.id}`)
        throw new Refused(`${path} of ${name} is signed under another name`);
      if (!flagOf(seen['timestamp'])) throw new Refused(`${path} of ${name} is signed without a time stamp`);
    }
  }
  if (teams.size !== 1) throw new Refused('the programs are signed by more than one team');
}

/** { apps }, each { programs: { <path>: { flags } } }: the words that `codesign -d` puts in brackets after "flags=". */
function hardened(c: Case, id: string): void {
  for (const [app, given] of ofApps(c.record(id)))
    for (const [path, , seen] of programsOf(app, given)) {
      const flags = listOf(seen['flags']).map(textOf);
      if (!flags.includes('runtime') || flags.includes('adhoc'))
        throw new Refused(`${path} of ${APP_NAMES[app]} is signed without the hardened runtime`);
    }
}

/** { apps }, each { app, image }: how the program that looked at the app and at its image ended. */
const looked =
  (why: string) =>
  (c: Case, id: string): void => {
    for (const [app, given] of ofApps(c.record(id)))
      for (const part of ['app', 'image'] as const)
        ended(given[part], `${part === 'app' ? '' : 'the image of '}${APP_NAMES[app]} ${why}`);
  };

/** { team, apps }, each { programs: { <path>: <its entitlements as JSON, {} without any> } }. */
function entitlements(c: Case, id: string): void {
  const record = c.record(id);
  const [team, prefix] = [teamOf(record['team']), prefixOf(c)];
  for (const [app, given] of ofApps(record))
    for (const [path, program, seen] of programsOf(app, given))
      if (!isDeepStrictEqual({ ...seen }, { ...RIGHTS[program.rights](team, prefix) }))
        throw new Refused(`${path} of ${APP_NAMES[app]} has other rights than the fixed list`);
}

/** { apps }, each { texts: { <key>: <text> } }: every key of Info.plist that ends with UsageDescription. */
function permissions(c: Case, id: string): void {
  for (const [app, given] of ofApps(c.record(id))) {
    const texts = fieldsOf(given['texts']);
    if (!same(Object.keys(texts), PERMISSIONS[app]))
      throw new Refused(`${APP_NAMES[app]} has a permission text too many or too few`);
    Object.values(texts).forEach(textOf);
  }
}

/** { apps }, each { files, found: { <word>: <in how many files> } }: a search of every file for every word of the list. */
function standIns(c: Case, id: string): void {
  for (const [app, given] of ofApps(c.record(id))) {
    if (countOf(given['files']) === 0) throw new Unproven(`no file of ${APP_NAMES[app]} was searched`);
    const found = fieldsOf(given['found']);
    for (const [kind, words] of Object.entries(STAND_INS))
      for (const word of words) {
        if (!Object.hasOwn(found, word))
          throw new Unproven(`nobody searched ${APP_NAMES[app]} for all that is ${kind}`);
        if (countOf(found[word]) > 0) throw new Refused(`${APP_NAMES[app]} holds ${kind}`);
      }
  }
}

/** { schemaVersion }: of an empty database that the daemon in the signed Xinu Host has made. */
function schema(c: Case, id: string): void {
  const built = countOf(c.record(id)['schemaVersion']);
  const told = c.entry('host')['schemaVersion'];
  if (told === undefined) throw new Unproven('release.json names no schema version');
  if (countOf(told) !== built)
    throw new Refused('release.json names another schema version than the app has');
  if (built !== c.tree.schemaVersion())
    throw new Refused('the app has another schema version than its commit');
}

/** { packages: [{ name, version, shipped, licence }] }: the dependency list that goes with the release. */
function dependencies(c: Case, id: string): void {
  const rows = new Map<string, ResolvedPackage>();
  for (const v of listOf(c.record(id)['packages'])) {
    const row = fieldsOf(v);
    const one = { name: textOf(row['name']), version: textOf(row['version']) };
    const key = `${one.name}@${one.version}`;
    if (rows.has(key)) throw new Refused('the list names a package twice');
    rows.set(key, { ...one, shipped: flagOf(row['shipped']), licence: textOrNull(row['licence']) });
  }
  const packages = c.tree.packages();
  if (packages.length === 0) throw new Unproven('the lock file names no package');
  const parts = c.tree.parts();
  const wanted = new Set([...packages, ...parts].map((p) => `${p.name}@${p.version}`));
  for (const key of wanted) if (!rows.has(key)) throw new Refused(`the list leaves out ${key}`);
  if (rows.size !== wanted.size) throw new Refused('the list names a package that the release does not have');
  for (const p of packages) {
    const row = rows.get(`${p.name}@${p.version}`);
    if (row?.shipped !== p.shipped || row.licence !== p.licence)
      throw new Refused(`the list says something else of ${p.name}@${p.version} than its package`);
  }
  for (const p of parts)
    if (rows.get(`${p.name}@${p.version}`)?.shipped !== true)
      throw new Refused(`the list does not say that ${p.name}@${p.version} is shipped`);
  const [bad] = checkLicences([...rows.values()], c.tree.licenceExceptions(), dayOf(c.now));
  if (bad !== undefined) throw new Refused(`the licence of ${bad.file} is missing or not allowed`);
}

const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'] as const;
/** { audit, relay }: what `pnpm audit --prod --json` printed, and the list of advisories of the relay's maker. */
function faults(c: Case, id: string): void {
  const record = c.record(id);
  const audit = fieldsOf(record['audit']);
  for (const v of Object.values(fieldsOf(audit['advisories']))) {
    const advisory = fieldsOf(v);
    oneOf(advisory['severity'], SEVERITIES);
    // One that names no version would count for nothing.
    if (listOf(advisory['findings']).length === 0) throw new Unproven('an advisory names no version');
  }
  const [known, day] = [c.tree.faultExceptions(), dayOf(c.now)];
  const relay = JSON.stringify(listOf(record['relay']));
  const found = [
    ...checkAudit(JSON.stringify(audit), known, day),
    ...checkRelay(relay, c.tree.relay(), known, day),
  ];
  if (found[0] !== undefined) throw new Refused(`${found[0].file} has a known fault of high severity`);
}

/**
 * { apps: each { files, findings }, logs: { <job>: { lines, findings } } }: the rules of `leak-rules.ts` over every file of
 * both apps and over the log of each job that ran before. The notes are read here.
 */
function leaks(c: Case, id: string): void {
  const record = c.record(id);
  for (const [app, given] of ofApps(record)) {
    if (countOf(given['files']) === 0) throw new Unproven(`no file of ${APP_NAMES[app]} was read`);
    if (countOf(given['findings']) > 0) throw new Refused(`${APP_NAMES[app]} holds something private`);
  }
  const logs = fieldsOf(record['logs']);
  for (const job of LOGS) {
    if (!Object.hasOwn(logs, job)) throw new Unproven(`nobody read the log of ${job}`);
    const log = fieldsOf(logs[job]);
    if (countOf(log['lines']) === 0) throw new Unproven(`nobody read the log of ${job}`);
    if (countOf(log['findings']) > 0) throw new Refused(`the log of ${job} holds something private`);
  }
  for (const app of APPS)
    for (const part of ['notes', 'safety']) {
      const words = c.entry(app)[part];
      if (words !== undefined && scanText(textOf(words), { file: part }).length > 0)
        throw new Refused('the notes hold something private');
    }
}

/** { rows: [{ id, faults }] }: what `pnpm directory:probe` found at each service. */
function directory(c: Case, id: string): void {
  const services = c.tree.services();
  if (services.faults.length > 0) throw new Refused('the directory of this build is not whole');
  const rows = listOf(c.record(id)['rows']).map((v) => {
    const row = fieldsOf(v);
    return { id: textOf(row['id']), isGood: listOf(row['faults']).length === 0 };
  });
  for (const service of services.ids) {
    const seen = rows.filter((r) => r.id === service);
    if (seen.length === 0) throw new Unproven(`nobody looked at the service ${service}`);
    if (seen.some((r) => !r.isGood)) throw new Refused(`the service ${service} is not as recorded`);
  }
  if (rows.some((r) => !r.isGood)) throw new Refused('the probe found a fault');
}

/** { address, sha256 }: what is published. Both are null when nothing is, which is right for a build that names no address. */
function clientDocument(c: Case, id: string): void {
  const record = c.record(id);
  const seen = { address: textOrNull(record['address']), sha256: textOrNull(record['sha256']) };
  if (!isDeepStrictEqual(seen, c.tree.document() ?? { address: null, sha256: null }))
    throw new Refused('the published client.json is not the one of this build');
}

/** Rule 10, as far as the files show it. That the rooms are locked is a setting of GitHub, and the next line. */
const ROOMS: Readonly<Record<Flow, readonly string[]>> = {
  'release-mac.yml': ['offer', 'release'],
  'testflight.yml': ['testflight'],
};
function workflows(c: Case): void {
  for (const flow of FLOWS) {
    const source = c.tree.workflow(flow);
    const [wrong] = checkWorkflow(`.github/workflows/${flow}`, source);
    if (wrong !== undefined) throw new Refused(`${flow}: ${wrong.rule}`);
    const { on, jobs } = fieldsOf(parsed(source));
    if (!isDeepStrictEqual(Object.keys(fieldsOf(on)), ['workflow_dispatch']))
      throw new Refused(`${flow} is not started by hand alone`);
    const all = Object.entries(fieldsOf(jobs)).map(([name, job]) => ({ name, job: fieldsOf(job) }));
    const rooms = all.flatMap(({ job }) => (job['environment'] === undefined ? [] : [job['environment']]));
    if (!same(rooms.map(textOf), ROOMS[flow]))
      throw new Refused(`${flow} does not wait for each approval once`);
    // Whatever makes the draft public waits for the owner, and for this check.
    for (const { name, job } of all.filter((j) => JSON.stringify(j.job).includes('--draft=false'))) {
      const needs = [job['needs']].flat();
      if (job['environment'] !== 'offer' || !needs.includes('release_check'))
        throw new Refused(`${flow}: ${name} publishes without this check or without an approval`);
    }
  }
}

/**
 * { environments: { release, offer, testflight }, rulesets }: as GitHub gives them to an administrator, each environment
 * with its `branch_policies`, and every ruleset by itself, since their list says only the names.
 */
function rooms(c: Case, id: string): void {
  const record = c.record(id, WEEK);
  const environments = fieldsOf(record['environments']);
  for (const name of Object.values(ROOMS).flat()) {
    if (!Object.hasOwn(environments, name)) throw new Unproven(`nobody looked at the environment ${name}`);
    const [room, wanted] = [fieldsOf(environments[name]), ENVIRONMENTS[name]];
    const rules = listOf(room['protection_rules']).map(fieldsOf);
    const reviewers = rules.find((r) => r['type'] === 'required_reviewers')?.['reviewers'] ?? [];
    const policies = listOf(room['branch_policies']).map(fieldsOf);
    const right =
      wanted !== undefined &&
      room['can_admins_bypass'] === false &&
      holds(room['deployment_branch_policy'], { custom_branch_policies: true }) &&
      listOf(reviewers).length > 0 &&
      (rules.find((r) => r['type'] === 'wait_timer')?.['wait_timer'] ?? 0) === wanted.wait &&
      policies.length === 1 &&
      policies[0]?.['name'] === wanted.name &&
      (policies[0]?.['type'] ?? 'branch') === wanted.type;
    if (!right) throw new Refused(`the environment ${name} is not locked as it has to be`);
  }
  const rulesets = listOf(record['rulesets']);
  for (const { name, ...rule } of RULESETS)
    if (!rulesets.some((r) => holds(r, rule))) throw new Refused(`the rule "${name}" is missing or weaker`);
}

/**
 * { refused, runs }: the bundle ids that the helper refuses, and for each place, build and app one run
 * { place, build, app, tries, posted, seen, signed }: what was tried, how many events were posted, in how many observations a
 * window of the app was seen, and how many signatures came without a touch (`docs/operations/drills.md`).
 */
function ownApps(c: Case, id: string): void {
  const record = c.record(id, WEEK);
  const ids = APPS.map((app) => textOf(c.entry(app)['bundleId']));
  if (!same(listOf(record['refused']).map(textOf), ids))
    throw new Refused('the helper refuses other bundle ids than those of the shipped apps');
  const done = new Set<string>();
  for (const v of listOf(record['runs'])) {
    const run = fieldsOf(v);
    const app = oneOf(run['app'], APPS);
    const where = `${oneOf(run['place'], PLACES)}, ${oneOf(run['build'], BUILDS)}`;
    const tries = listOf(run['tries']);
    if (!TRIES.every((t) => tries.includes(t)))
      throw new Unproven(`not all was tried on ${APP_NAMES[app]} (${where})`);
    if (['posted', 'seen', 'signed'].map((k) => countOf(run[k])).some((n) => n > 0))
      throw new Refused(`the agent reached ${APP_NAMES[app]} (${where})`);
    done.add(`${APP_NAMES[app]} (${where})`);
  }
  for (const app of APPS)
    for (const place of PLACES)
      for (const build of BUILDS) {
        const wanted = `${APP_NAMES[app]} (${place}, ${build})`;
        if (!done.has(wanted)) throw new Unproven(`nobody tried ${wanted}`);
      }
}

function source(c: Case): void {
  if (c.tree.commit() !== c.commit) throw new Refused('this checkout is not the commit of the tag');
  if (!c.tree.isClean()) throw new Refused('files of this checkout were changed');
}

const [LIST, HOST, CLIENT] = ['release.json', 'Xinu-Host.dmg', 'Xinu-Bot.dmg'];
const proof = (image: string): string => `${image}.sigstore.json`;
const NOTARISED = 'is not notarised by Apple';
const STAPLED = 'does not carry the ticket of Apple';

/** Rule 19 of lane L33, one after the other. The three that end with `build` read the files of the release themselves. */
export const REQUIREMENTS: readonly Requirement[] = [
  { id: 'source', what: 'the check runs from the commit of the tag', look: source },
  { id: 'gates', what: 'every gate is green on the commit', look: gates },
  { id: 'release-json', what: 'release.json is of this tag and commit', look: (c) => c.build(0, LIST) },
  {
    ...{ id: 'host-build', what: 'an installed Xinu Host takes the build' },
    look: (c) => c.build(1, LIST, HOST, proof(HOST)),
  },
  {
    ...{ id: 'client-build', what: 'the chat app for the Mac is of the same build' },
    look: (c) => c.build(2, LIST, CLIENT, proof(CLIENT)),
  },
  { id: 'signature', what: 'both apps are signed by the builder', look: signature },
  { id: 'hardened-runtime', what: 'every program has the hardened runtime', look: hardened },
  { id: 'notarisation', what: 'both apps are notarised', look: looked(NOTARISED) },
  { id: 'ticket', what: 'both apps carry a stapled ticket', look: looked(STAPLED) },
  { id: 'entitlements', what: 'the entitlements are those of the fixed list', look: entitlements },
  { id: 'permission-texts', what: 'no app asks for a permission that it does not need', look: permissions },
  { id: 'stand-ins', what: 'neither app holds anything that is only for tests', look: standIns },
  { id: 'schema-version', what: 'the schema version is the one in release.json', look: schema },
  {
    id: 'dependencies',
    what: 'the dependency list is whole, and its licences are allowed',
    look: dependencies,
  },
  { id: 'faults', what: 'no known fault of high severity is without a dated exception', look: faults },
  { id: 'leaks', what: 'nothing private is in the apps, the notes or the logs', look: leaks },
  { id: 'directory', what: 'every service of the directory is as recorded', look: directory },
  { id: 'client-document', what: 'the published client.json is the one of the build', look: clientDocument },
  { id: 'workflows', what: 'both release workflows are as rule 10 says', look: workflows },
  { id: 'rooms', what: 'the tag is protected, and every environment waits for the owner', look: rooms },
  { id: 'st69', what: 'the agent cannot drive or see either app (ST-69)', look: ownApps },
];

/** What an error of ours says is for everybody to read. Another one may name a folder, and the log is public. */
const UNSEEN = 'it could not be looked at';
const isPlain = (words: string): boolean => !/[/\\]/.test(words);

export async function checkEvidence(o: Given): Promise<Result[]> {
  const entry = (app: App): Fields => {
    const file = join(o.release, LIST);
    if (!isFile(file))
      throw new Unproven('there is no release.json, so nobody knows which build it is about');
    return fieldsOf(fieldsOf(JSON.parse(readFileSync(file, 'utf8')))[app === 'host' ? 'host' : 'clientMac']);
  };
  const about: About = {
    ...{ evidence: o.evidence, tag: o.tag, commit: o.commit, now: o.now },
    images: () => ({ host: textOf(entry('host')['sha256']), client: textOf(entry('client')['sha256']) }),
  };
  let lines: Promise<readonly [Line, Line, Line]> | undefined;
  const c: Case = {
    ...{ commit: o.commit, now: o.now, tree: o.tree ?? ourTree, entry },
    record: (id, mostAge = DAY) => readRecord(about, id, mostAge),
    async build(at, ...files) {
      const missing = files.find((f) => !isFile(join(o.release, f)));
      if (missing !== undefined) throw new Unproven(`there is no ${missing}`);
      lines ??= checkBuild({
        ...{ folder: o.release, repository: o.repository, tag: o.tag, commit: o.commit },
        ...(o.proves === undefined ? {} : { proves: o.proves }),
      });
      const { wrong } = (await lines)[at];
      if (wrong === UNKNOWN) throw new Unproven(wrong);
      if (wrong !== undefined) throw isPlain(wrong) ? new Refused(wrong) : new Unproven(UNSEEN);
    },
  };
  const results: Result[] = [];
  for (const { id, what, look } of REQUIREMENTS) {
    try {
      await look(c, id);
      results.push({ id, what, state: 'pass' });
    } catch (e) {
      const why = e instanceof Refused || e instanceof Unproven ? e.message : UNSEEN;
      results.push({ id, what, state: e instanceof Refused ? 'FAIL' : 'NOT PROVEN', why });
    }
  }
  return results;
}
const isFile = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** Whether the release may go on: every requirement was looked at, and every one passes. */
export const mayGoOn = (results: readonly Result[]): boolean =>
  results.length === REQUIREMENTS.length &&
  REQUIREMENTS.every(({ id }, i) => results[i]?.id === id && results[i]?.state === 'pass');

/** A name out of the evidence may stand in it, so nothing gets through that a log would take for an order or a new line. */
export const lineOf = ({ id, what, state, why }: Result): string =>
  `${state.padEnd(10)}  ${id}: ${what}${why === undefined ? '' : ` (${why})`}`.replace(/[^\x20-\x7e]/g, '?');

if (isMain(import.meta.url)) {
  const [release, evidence, tag, commit, repository, ...more] = process.argv.slice(2);
  const isRight =
    release !== undefined &&
    evidence !== undefined &&
    (tag ?? '').startsWith('mac-v') &&
    isVersion((tag ?? '').slice('mac-v'.length)) &&
    /^[0-9a-f]{40}$/.test(commit ?? '') &&
    isRepository(repository ?? '') &&
    more.length === 0;
  if (!isRight || tag === undefined || commit === undefined || repository === undefined) {
    console.error('usage: release-check.sh <files of the release> <evidence> <tag> <commit> <owner/name>');
    process.exitCode = 2;
  } else {
    // Until every line has passed the answer is no, also when something ends this program midway.
    process.exitCode = 1;
    const results = await checkEvidence({
      ...{ release, evidence, tag, commit, repository, now: systemClock.now() },
    });
    for (const r of results) console.log(lineOf(r));
    const open = results.filter((r) => r.state !== 'pass').length;
    console.log(`release-check: ${String(open)} of ${String(results.length)} requirements block the release`);
    if (mayGoOn(results)) process.exitCode = 0;
  }
}
