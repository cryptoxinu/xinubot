import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { because } from '../../daemon/src/update/release.ts';
import { filled } from '../../tools/src/host-app.ts';
import { ROOT } from '../../tools/src/lib.ts';
import { parsed } from '../../tools/src/workflows.ts';
import { type Body, LOGS, PREFIX, TEAM, evidenceOf, run as runOf } from '../test/update/evidence-fixture.ts';
import { UNREAD, logsOf } from './evidence-flows.ts';
import {
  type App,
  FOR_NOTES,
  PERMISSIONS,
  PROGRAMS,
  RIGHTS,
  type RightsFile,
  STAND_INS,
  TRIES,
  rightsOf,
  textsOf,
} from './evidence-lists.ts';
import { fieldsOf } from './evidence-record.ts';
import type { Tree } from './evidence-tree.ts';
import { type Given, REQUIREMENTS, type Result, checkEvidence, lineOf, mayGoOn } from './release-evidence.ts';

const [TAG, COMMIT, OTHER] = ['mac-v1.2.0', 'c0'.repeat(20), 'd1'.repeat(20)];
const NOW = Date.parse('2027-01-10T12:00:00Z');
const IMAGES: Readonly<Record<App, Buffer>> = {
  host: Buffer.alloc(3_000, 7),
  client: Buffer.alloc(2_000, 9),
};
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const DIGESTS = { host: sha256(IMAGES.host), client: sha256(IMAGES.client) };

type Bend = (e: Body) => void;
type Path = readonly (string | number)[];
/** Where the last step of the path lies: an object, or a list by its numbers. */
const holderOf = (e: Body, path: Path): Body =>
  path.slice(0, -1).reduce<Body>((v, step) => v[step] as Body, e);
const last = (path: Path): string => String(path.at(-1));
const put =
  (path: Path, value: unknown): Bend =>
  (e) =>
    void (holderOf(e, path)[last(path)] = value);
const cut =
  (...path: Path): Bend =>
  (e) =>
    void Reflect.deleteProperty(holderOf(e, path), last(path));
const listAt = (e: Body, path: Path): unknown[] => holderOf(e, path)[last(path)] as unknown[];
const add =
  (path: Path, value: unknown): Bend =>
  (e) =>
    void listAt(e, path).push(value);
const pop =
  (...path: Path): Bend =>
  (e) =>
    void listAt(e, path).pop();

const RAN = '2027-01-10T08:00:00Z';
const run = (name: string, more: object = {}): object => runOf(name, COMMIT, RAN, more);
const PACKAGES = [
  { name: 'shipped-one', version: '1.0.0', shipped: true, licence: 'MIT' },
  { name: 'tool-one', version: '2.0.0', shipped: false, licence: 'ISC' },
];
const PART = { name: 'a-model', version: '3', source: 'https://example.com/a-model', digest: 'd1' };
const FILES = (app: App): string[] => ['Contents/Info.plist', `Contents/MacOS/${app}`, 'Contents/PkgInfo'];
const flowOf = (flow: string): string => readFileSync(join(ROOT, '.github/workflows', flow), 'utf8');

/** The evidence of a release in which all is right, made anew for each test. */
const evidence = (workflow = flowOf('release-mac.yml')): Record<string, Body> =>
  evidenceOf({
    ...{ commit: COMMIT, ran: RAN, files: FILES, schemaVersion: 41, document: null },
    packages: [...PACKAGES, { ...PART, shipped: true, licence: 'MIT' }],
    services: { ids: ['one', 'two'], leftOut: [] },
    workflow,
  });
const tree: Tree = {
  ...{ commit: () => COMMIT, isClean: () => true, schemaVersion: () => 41 },
  ...{ packages: () => PACKAGES, parts: () => [PART] },
  ...{ licenceExceptions: () => [], faultExceptions: () => [] },
  makers: () => ({ relay: '1.7.0', ffi: '2.0.0', iroh: '1.7.0', noq: '1.7.0' }),
  ...{ services: () => ({ ids: ['one', 'two'], faults: [], leftOut: [] }), document: () => null },
  ...{ files: FILES, workflow: flowOf },
};
const entry = (app: App): Body => ({
  ...{ bundleId: `${PREFIX}.${app}`, version: '1.2.0', build: 7, commit: COMMIT, minMacos: '26.0' },
  ...{ sha256: DIGESTS[app], size: IMAGES[app].length, schemaVersion: 41, notes: 'New.' },
});

interface Lab {
  files: Record<string, Body>;
  list: { host: Body; clientMac: Body };
  release: string;
  evidence: string;
}
interface Change {
  /** Bends the evidence, or release.json, before both are written. */
  bend?: (lab: Lab) => void;
  /** Touches the files once they are there. */
  after?: (lab: Lab) => void;
  tree?: Partial<Tree>;
  given?: Partial<Given>;
}
async function resultsOf(t: TestContext, { bend, after, ...o }: Change = {}): Promise<Result[]> {
  const root = mkdtempSync(join(tmpdir(), 'xinu-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lab: Lab = {
    ...{ files: structuredClone(evidence()), list: { host: entry('host'), clientMac: entry('client') } },
    ...{ release: join(root, 'release'), evidence: join(root, 'evidence') },
  };
  for (const body of Object.values(lab.files))
    Object.assign(body, {
      ...{ v: 1, tag: TAG, commit: COMMIT, images: { ...DIGESTS }, made: '2027-01-10T11:00:00Z' },
    });
  bend?.(lab);
  mkdirSync(lab.release);
  mkdirSync(lab.evidence);
  writeFileSync(join(lab.release, 'release.json'), JSON.stringify(lab.list));
  for (const [app, name] of [['host', 'Xinu-Host.dmg'] as const, ['client', 'Xinu-Bot.dmg'] as const]) {
    writeFileSync(join(lab.release, name), IMAGES[app]);
    writeFileSync(join(lab.release, `${name}.sigstore.json`), 'the proof');
  }
  for (const [id, body] of Object.entries(lab.files))
    writeFileSync(join(lab.evidence, `${id}.json`), JSON.stringify(body));
  after?.(lab);
  const results = await checkEvidence({
    ...{ release: lab.release, evidence: lab.evidence, repository: 'example/xinubot' },
    ...{ tag: TAG, commit: COMMIT, now: NOW, tree: { ...tree, ...o.tree } },
    // The check of the proof itself is of `provenance.test.ts`.
    proves: (proof) => assert.equal(proof, 'the proof'),
    ...o.given,
  });
  // One result for each requirement, in their order, whatever is wrong.
  assert.deepEqual(
    results.map((r) => r.id),
    REQUIREMENTS.map((r) => r.id),
  );
  for (const r of results) assert.ok(!lineOf(r).includes(root), 'the log names a folder');
  return results;
}
const openOf = (results: readonly Result[]): Record<string, string> =>
  Object.fromEntries(results.filter((r) => r.state !== 'pass').map((r) => [r.id, r.state]));
/** Exactly this requirement blocks the release, in this way. */
async function blocks(t: TestContext, id: string, state: Result['state'], change: Change, why?: RegExp) {
  const results = await resultsOf(t, change);
  assert.deepEqual(openOf(results), { [id]: state }, String(change.bend ?? change.after ?? id));
  assert.equal(mayGoOn(results), false);
  if (why !== undefined) assert.match(results.find((r) => r.id === id)?.why ?? '', why);
}
const IDS = Object.keys(evidence());

test('release_evidence: a release with all its evidence may go on', async (t) => {
  const results = await resultsOf(t);
  assert.deepEqual(openOf(results), {});
  assert.equal(mayGoOn(results), true);
  // Fewer answers than requirements are no yes, and neither is one answer twice.
  assert.equal(mayGoOn([]), false);
  assert.equal(mayGoOn(results.slice(1)), false);
  assert.equal(mayGoOn(results.map((r) => results[0] ?? r)), false);
});

test('release_evidence: each piece that is missing, cut off or no plain file blocks by itself', async (t) => {
  // These read the release and the checkout themselves.
  const own = ['source', 'release-json', 'host-build', 'client-build', 'workflows'];
  assert.deepEqual([...IDS, ...own].sort(), REQUIREMENTS.map((r) => r.id).sort());
  for (const id of IDS) {
    const at = (lab: Lab): string => join(lab.evidence, `${id}.json`);
    await blocks(t, id, 'NOT PROVEN', { after: (lab) => rmSync(at(lab)) }, /^there is no /);
    await blocks(t, id, 'NOT PROVEN', { after: (lab) => writeFileSync(at(lab), '{"v":1,') }, /form/);
    await blocks(t, id, 'NOT PROVEN', { after: (lab) => writeFileSync(at(lab), '[]') }, /form/);
    const linked = (lab: Lab): void => {
      const other = join(lab.release, 'elsewhere.json');
      writeFileSync(other, readFileSync(at(lab)));
      rmSync(at(lab));
      symlinkSync(other, at(lab));
    };
    await blocks(t, id, 'NOT PROVEN', { after: linked }, /form/);
  }
});

test('release_evidence: evidence of another build or another time proves nothing', async (t) => {
  const old = (id: string): string =>
    ['rooms', 'st69'].includes(id) ? '2027-01-03T11:59:59Z' : '2027-01-09T11:59:59Z';
  for (const id of IDS) {
    const heads: [object, RegExp][] = [
      [{ v: 2 }, /form/],
      [{ tag: 'mac-v1.1.0' }, /another tag or commit/],
      [{ commit: OTHER }, /another tag or commit/],
      [{ images: { ...DIGESTS, client: DIGESTS.host } }, /other images/],
      [{ images: undefined }, /form/],
      [{ made: old(id) }, /too old/],
      [{ made: '2027-01-10T12:06:00Z' }, /time to come/],
      [{ made: 'today' }, /form/],
    ];
    for (const [head, why] of heads)
      await blocks(
        t,
        id,
        'NOT PROVEN',
        { bend: (lab) => void Object.assign(lab.files[id] ?? {}, head) },
        why,
      );
    // A word that says "passed" is no evidence.
    const claims = { v: 1, tag: TAG, commit: COMMIT, images: DIGESTS, made: '2027-01-10T11:00:00Z' };
    const says = { bend: (lab: Lab) => void (lab.files[id] = { ...claims, passed: true, status: 'pass' }) };
    const open = openOf(await resultsOf(t, says));
    assert.deepEqual(Object.keys(open), [id]);
  }
});

const DAEMON = 'Contents/Resources/daemon/xinud';
const VM = 'Contents/MacOS/xinu-vm';
const BOT = 'Contents/MacOS/Xinu Bot';
const HIGH = { 1: { module_name: 'shipped-one', severity: 'high', findings: [{ version: '1.0.0' }] } };
const OF_RELAY = {
  ...{ ghsa_id: 'GHSA-1', severity: 'critical' },
  vulnerabilities: [
    { package: { name: 'iroh-relay' }, vulnerable_version_range: '<= 1.7.0', patched_versions: '' },
  ],
};
const [HOST, CLIENT] = [
  ['apps', 'host', 'programs'],
  ['apps', 'client', 'programs'],
];
const [CI, MAC] = [
  ['checks', 'ci'],
  ['checks', 'mac'],
];
const [RELEASE, OFFER, TESTFLIGHT] = ['release', 'offer', 'testflight'].map((r) => ['environments', r]) as [
  string[],
  string[],
  string[],
];

/** Both rights that a bot needs for Notes, with the apps that the exception names. */
const forNotes =
  (programs: string[], program: string, names: string[]): Bend =>
  (e) => {
    for (const right of Object.keys(FOR_NOTES.rights))
      put([...programs, program, right], right.includes('exception') ? names : true)(e);
  };

/** One thing that is wrong, in the evidence of the requirement. */
const WRONG: Readonly<Record<string, Bend[]>> = {
  gates: [
    put(MAC, []),
    put(MAC, [run('ci')]),
    put(MAC, [run('mac', { head_sha: OTHER })]),
    put(CI, [run('ci', { app: { slug: 'another' } })]),
    put(CI, [run('ci', { status: 'in_progress', conclusion: null })]),
    put(CI, [run('ci', { conclusion: 'skipped' })]),
    // The newest run counts.
    add(CI, run('ci', { conclusion: 'failure', started_at: '2027-01-10T09:00:00Z' })),
  ],
  signature: [
    put(['apps', 'host', 'valid'], 1),
    put(['apps', 'client', 'developerId'], 3),
    put([...HOST, DAEMON, 'identifier'], 'org.example.host'),
    put([...CLIENT, BOT, 'team'], 'EXAMPLE123'),
    put([...HOST, VM, 'timestamp'], false),
    put([...CLIENT, 'Contents/MacOS/other'], {}),
  ],
  'hardened-runtime': [
    put([...HOST, DAEMON, 'flags'], []),
    put([...CLIENT, BOT, 'flags'], ['adhoc', 'runtime']),
  ],
  notarisation: [put(['apps', 'host', 'app'], 3), put(['apps', 'client', 'image'], 1)],
  ticket: [put(['apps', 'client', 'app'], 65), put(['apps', 'host', 'image'], 65)],
  entitlements: [
    put([...CLIENT, BOT, 'com.apple.security.device.camera'], true),
    cut(...CLIENT, BOT, 'com.apple.security.app-sandbox'),
    put([...HOST, DAEMON, 'com.apple.security.get-task-allow'], true),
    put([...HOST, VM], {}),
    put(['team'], 'EXAMPLE123'),
    // One of the two for Notes does nothing alone, and the exception is for no other app and for no other program.
    ...Object.entries(FOR_NOTES.rights).map(([right, value]) => put([...CLIENT, BOT, right], value)),
    forNotes(CLIENT, BOT, ['com.apple.Notes', 'com.apple.mail']),
    forNotes(HOST, VM, ['com.apple.Notes']),
  ],
  'permission-texts': [
    put(['apps', 'client', 'texts', 'NSCameraUsageDescription'], 'Why.'),
    cut('apps', 'client', 'texts', 'NSMicrophoneUsageDescription'),
    cut('apps', 'host', 'texts', 'NSContactsUsageDescription'),
  ],
  'stand-ins': [
    ...Object.values(STAND_INS).map(([word]) => put(['apps', 'client', 'found', word], 1)),
    add(['apps', 'client', 'files'], 'Contents/MacOS/another'),
  ],
  'schema-version': [put(['schemaVersion'], 40)],
  dependencies: [
    pop('packages'),
    add(['packages'], PACKAGES[0]),
    add(['packages'], { name: 'more', version: '1', shipped: true, licence: 'MIT' }),
    put(['packages', 0, 'name'], 'another-one'),
    put(['packages', 0, 'licence'], 'ISC'),
    put(['packages', 0, 'shipped'], false),
    put(['packages', 2, 'licence'], null),
    put(['packages', 2, 'licence'], 'GPL-3.0'),
    put(['packages', 2, 'shipped'], false),
    put(['packages', 2, 'source'], 'https://example.com/another'),
    put(['packages', 2, 'digest'], 'd2'),
    cut('packages', 2, 'digest'),
  ],
  faults: [
    put(['audit', 'advisories'], HIGH),
    put(['makers', 'iroh'], [OF_RELAY]),
    put(['makers', 'noq'], [OF_RELAY]),
  ],
  leaks: [put(['apps', 'host', 'findings'], 1), add(['apps', 'host', 'files'], 'Contents/more')],
  logs: LOGS.map((job) => put(['logs', job, 'findings'], 2)),
  directory: [
    put(['rows', 1, 'faults'], ['another issuer']),
    add(['rows'], { id: 'one', faults: ['another issuer'] }),
    add(['rows'], { id: 'client document', faults: ['another one'] }),
    // It says that a service is not in the build, and the build offers it.
    add(['leftOut'], { id: 'two', reason: 'it was away' }),
  ],
  'client-document': [put(['address'], 'https://xinubot.example/client.json')],
  rooms: [
    put([...RELEASE, 'can_admins_bypass'], true),
    put([...OFFER, 'protection_rules'], []),
    put([...RELEASE, 'protection_rules', 1, 'wait_timer'], 0),
    put([...TESTFLIGHT, 'branch_policies'], [{ name: '*', type: 'branch' }]),
    add([...RELEASE, 'branch_policies'], { name: 'main', type: 'branch' }),
    put(['rulesets', 1, 'enforcement'], 'disabled'),
    pop('rulesets'),
  ],
  st69: [
    pop('refused'),
    put(['refused'], ['dev.example.host', 'dev.example.client']),
    put(['runs', 0, 'posted'], 1),
    put(['runs', 5, 'seen'], 1),
    put(['runs', 11, 'signed'], 1),
    // A good run of the same kind does not hide a bad one.
    add(['runs'], {
      ...{ app: 'host', place: 'host', build: 'published', tries: TRIES },
      ...{ posted: 1, seen: 0, signed: 0 },
    }),
  ],
};
/** One thing that nobody has looked at. */
const UNSEEN: Readonly<Record<string, Bend[]>> = {
  gates: [cut(...MAC), put([...MAC, 0, 'started_at'], 'soon')],
  signature: [cut(...HOST, VM), put(['apps', 'host', 'valid'], true)],
  'hardened-runtime': [cut(...HOST, DAEMON)],
  notarisation: [cut('apps', 'client'), put(['apps', 'host', 'app'], 'accepted')],
  ticket: [cut('apps', 'host', 'image')],
  entitlements: [cut(...HOST, DAEMON)],
  'permission-texts': [put(['apps', 'client', 'texts', 'NSLocalNetworkUsageDescription'], '')],
  // A search that stopped early has read some files, and says so.
  'stand-ins': [
    pop('apps', 'host', 'files'),
    put(['apps', 'host', 'files'], []),
    put(['apps', 'host', 'files'], 3),
    put(['apps', 'client', 'files', 1], 'Contents/PkgInfo'),
    cut('apps', 'host', 'found', 'SoftwareHostKey'),
  ],
  'schema-version': [put(['schemaVersion'], '41')],
  dependencies: [put(['packages'], {})],
  faults: [
    put(['audit'], { error: 'no answer' }),
    put(['makers'], {}),
    cut('makers', 'noq'),
    put(['makers', 'iroh-ffi'], {}),
    put(['audit', 'advisories'], { 1: { ...HIGH[1], severity: 'HIGH' } }),
    put(['audit', 'advisories'], { 1: { ...HIGH[1], findings: [] } }),
  ],
  leaks: [pop('apps', 'client', 'files'), put(['apps', 'client', 'files'], 3)],
  logs: LOGS.flatMap((job) => [
    cut('logs', job),
    pop('logs', job, 'steps'),
    put(['logs', job, 'steps'], []),
    put(['logs', job, 'ended'], false),
    put(['logs', job, 'steps'], 7),
  ]),
  directory: [pop('rows'), cut('leftOut')],
  'client-document': [cut('address')],
  rooms: [cut(...OFFER)],
  st69: [
    pop('runs'),
    pop('runs', 3, 'tries'),
    put(['runs', 3, 'place'], 'elsewhere'),
    cut('runs', 3, 'seen'),
  ],
};

test('release_evidence: each requirement that is not met is refused, and named alone', async (t) => {
  assert.deepEqual(Object.keys(WRONG).sort(), [...IDS].sort());
  for (const [id, all] of Object.entries(WRONG))
    for (const bend of all) await blocks(t, id, 'FAIL', { bend: (lab) => bend(lab.files[id] ?? {}) });
});

test('release_evidence: what nobody has looked at is not proven, and named alone', async (t) => {
  assert.deepEqual(Object.keys(UNSEEN).sort(), [...IDS].sort());
  for (const [id, all] of Object.entries(UNSEEN))
    for (const bend of all) await blocks(t, id, 'NOT PROVEN', { bend: (lab) => bend(lab.files[id] ?? {}) });
});

test('release_evidence: a dated exception lifts a fault until its day', async (t) => {
  const change = (expires: string): Change => ({
    bend: (lab) => put(['audit', 'advisories'], HIGH)(lab.files['faults'] ?? {}),
    tree: {
      faultExceptions: () => [{ package: 'shipped-one', version: '1.0.0', reason: 'not reached', expires }],
    },
  });
  assert.deepEqual(openOf(await resultsOf(t, change('2027-01-10'))), {});
  await blocks(t, 'faults', 'FAIL', change('2027-01-09'));
});

test('release_evidence: the files of the release are looked at themselves', async (t) => {
  const gone =
    (name: string) =>
    (lab: Lab): void =>
      rmSync(join(lab.release, name));
  for (const [id, image] of [
    ['host-build', 'Xinu-Host.dmg'] as const,
    ['client-build', 'Xinu-Bot.dmg'] as const,
  ]) {
    await blocks(t, id, 'NOT PROVEN', { after: gone(image) }, /^there is no /);
    await blocks(t, id, 'NOT PROVEN', { after: gone(`${image}.sigstore.json`) }, /^there is no /);
    const other = (lab: Lab): void => writeFileSync(join(lab.release, image), Buffer.alloc(3_000, 1));
    await blocks(t, id, 'FAIL', { after: other });
  }
  const proves = (): never => {
    throw because('no_provenance', 'bad_signature');
  };
  const unproven = await resultsOf(t, { given: { proves } });
  assert.deepEqual(openOf(unproven), { 'host-build': 'FAIL', 'client-build': 'FAIL' });

  // Without the list nothing is known to be about this build. What stands in the checkout still is.
  const results = await resultsOf(t, { after: gone('release.json') });
  const known = results.filter((r) => r.state === 'pass').map((r) => r.id);
  assert.deepEqual(known, ['source', 'workflows']);
  assert.ok(results.every((r) => r.state !== 'FAIL'));

  const another = await resultsOf(t, { bend: ({ list }) => void (list.host['version'] = '1.3.0') });
  assert.deepEqual(openOf(another), {
    ...{ 'release-json': 'FAIL', 'host-build': 'NOT PROVEN', 'client-build': 'NOT PROVEN' },
  });
  const noSchema: Change = { bend: ({ list }) => void Reflect.deleteProperty(list.host, 'schemaVersion') };
  await blocks(t, 'schema-version', 'NOT PROVEN', noSchema, /names no schema version/);
  await blocks(t, 'schema-version', 'FAIL', { bend: ({ list }) => void (list.host['schemaVersion'] = 40) });
  // Put together here, so that the check of this repository finds no address in it.
  const address = ['somebody', 'real-name.org'].join('@');
  const told: Change = { bend: ({ list }) => void (list.host['notes'] = `Ask ${address}`) };
  await blocks(t, 'leaks', 'FAIL', told, /^the notes hold something private$/);
});

test('release_evidence: the checkout is held to the tag, and one that cannot be read proves nothing', async (t) => {
  await blocks(t, 'source', 'FAIL', { tree: { commit: () => OTHER } });
  await blocks(t, 'source', 'FAIL', { tree: { isClean: () => false } });
  await blocks(t, 'schema-version', 'FAIL', { tree: { schemaVersion: () => 42 } });
  await blocks(t, 'dependencies', 'NOT PROVEN', { tree: { packages: () => [] } });
  await blocks(t, 'directory', 'FAIL', {
    tree: { services: () => ({ ids: ['one'], faults: ['wrong'], leftOut: [] }) },
  });
  const fails = (): never => {
    throw new Error('ENOENT: /somebody/somewhere');
  };
  const broken: [string, Partial<Tree>][] = [
    ['source', { commit: fails }],
    ['schema-version', { schemaVersion: fails }],
    ['dependencies', { packages: fails }],
    ['faults', { makers: fails }],
    ['directory', { services: fails }],
    ['client-document', { document: fails }],
    ['workflows', { workflow: (flow) => (flow === 'testflight.yml' ? fails() : flowOf(flow)) }],
  ];
  for (const [id, bad] of broken)
    await blocks(t, id, 'NOT PROVEN', { tree: bad }, /^it could not be looked at$/);

  // A build whose files nobody knows was not searched, whatever the search says.
  assert.deepEqual(openOf(await resultsOf(t, { tree: { files: () => [] } })), {
    ...{ 'stand-ins': 'NOT PROVEN', leaks: 'NOT PROVEN' },
  });

  const published = { address: 'https://xinubot.example/client.json', sha256: 'a'.repeat(64) };
  const document = (): typeof published => published;
  await blocks(t, 'client-document', 'FAIL', { tree: { document } });
  const seen = await resultsOf(t, {
    tree: { document },
    bend: (lab) => void Object.assign(lab.files['client-document'] ?? {}, published),
  });
  assert.deepEqual(openOf(seen), {});
});

/** A job that somebody adds to a workflow of the release, and that nothing is wrong with. */
const ONE_MORE = `  one_more:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    steps:
      - run: echo done

`;

test('release_evidence: a workflow that breaks rule 10 is refused', async (t) => {
  const [MAC, OFFER, PHONE] = ['release-mac.yml', 'release-offer.yml', 'testflight.yml'];
  const check = '      - run: >-\n          scripts/release-check.sh "$RUNNER_TEMP/out"';
  const other = '      - run: >-\n          node evals/update/release-check.ts "$RUNNER_TEMP/out"';
  const command = '"$GITHUB_REPOSITORY"\n\n  # The last step';
  const changed: [string, string, string][] = [
    [MAC, 'workflow_dispatch:', 'workflow_dispatch:\n  push:'],
    [OFFER, '\non:\n', '\non:\n  push:\n'],
    [PHONE, 'workflow_dispatch:', 'workflow_dispatch:\n  push:'],
    [MAC, 'runs-on: ubuntu-24.04', 'runs-on: self-hosted'],
    [OFFER, 'environment: offer', 'environment: release'],
    [OFFER, '    environment: offer\n', ''],
    [OFFER, 'needs: release_check\n', 'needs: signed\n'],
    // Another program in the place of the check, and the right one that is asked or heard in another way.
    [MAC, check, other],
    [OFFER, check, other],
    [OFFER, check, check.replace('run:', 'continue-on-error: true\n        run:')],
    [OFFER, check, check.replace('run:', 'shell: bash {0} || true\n        run:')],
    [OFFER, command, command.replace('\n', ' --before-trials\n')],
    [OFFER, command, command.replace('\n', ' || true\n')],
    [OFFER, command, command.replace('\n', '\n      - run: echo done\n')],
    [OFFER, '\njobs:\n', '\nenv:\n  NODE_OPTIONS: --import=./other.ts\n\njobs:\n'],
    [OFFER, '\njobs:\n', '\ndefaults:\n  run:\n    shell: bash {0} || true\n\njobs:\n'],
    [OFFER, '  release_check:\n', '  release_check:\n    continue-on-error: true\n'],
    // The check would read the log of a job that may still write into it, and nobody that of a new one.
    [MAC, '    needs: host_app\n', '    needs: host_app_build\n'],
    [OFFER, '  release_check:\n', `${ONE_MORE}  release_check:\n`],
    // A second way out.
    [
      MAC,
      'gh release create "$GITHUB_REF_NAME" --draft ',
      'gh release create "$GITHUB_REF_NAME" --draft=false ',
    ],
  ];
  for (const [file, from, to] of changed) {
    const workflow = (flow: string): string => {
      const text = flowOf(flow);
      if (flow !== file) return text;
      assert.ok(text.includes(from), from);
      return text.replace(from, () => to);
    };
    // The logs are those of a run of the changed workflow, so that nothing but the change speaks against it.
    const { logs } = evidence(workflow(MAC));
    const bend = (lab: Lab): void => void Object.assign(lab.files['logs'] ?? {}, logs);
    await blocks(t, 'workflows', 'FAIL', { tree: { workflow }, bend });
  }
});

test('release_evidence: every job of both workflows is in the evidence, or has a reason why it is not', async (t) => {
  const jobsOf = (file: string): string[] => Object.keys(fieldsOf(fieldsOf(parsed(flowOf(file)))['jobs']));
  const unread = {
    'release-mac.yml': ['release_check'],
    'release-offer.yml': ['signed', 'release_check', 'offer'],
  };
  // What the workflows have today, word by word. A new job is missing here until somebody has thought about its log.
  assert.deepEqual(jobsOf('release-mac.yml'), [...LOGS, ...unread['release-mac.yml']]);
  assert.deepEqual(jobsOf('release-offer.yml'), unread['release-offer.yml']);
  assert.deepEqual(logsOf(fieldsOf(parsed(flowOf('release-mac.yml')))), LOGS);
  for (const [file, names] of Object.entries(unread)) {
    const reasons = Object.entries(UNREAD[file as keyof typeof UNREAD]);
    assert.deepEqual(reasons.map(([name]) => name).sort(), [...names].sort());
    for (const [name, reason] of reasons) assert.ok(reason.length > 20, name);
  }

  // The workflow itself says which logs there have to be: one more job that the check waits for, and its log is missing.
  const more = (flow: string): string =>
    flowOf(flow).replace('  release_check:\n', () => `${ONE_MORE}  release_check:\n`);
  const workflow = (flow: string): string =>
    flow === 'release-mac.yml'
      ? more(flow).replace('    needs: host_app\n', '    needs: [host_app, one_more]\n')
      : flowOf(flow);
  await blocks(t, 'logs', 'NOT PROVEN', { tree: { workflow } }, /^nobody read the log of one_more$/);
});

test('release_evidence: before the trials only the two records of the owner may be missing', async (t) => {
  const gone =
    (...ids: string[]) =>
    (lab: Lab): void => {
      for (const id of ids) rmSync(join(lab.evidence, `${id}.json`));
    };
  const waits = await resultsOf(t, { after: gone('rooms', 'st69') });
  assert.deepEqual(openOf(waits), { rooms: 'NOT PROVEN', st69: 'NOT PROVEN' });
  assert.deepEqual([mayGoOn(waits), mayGoOn(waits, true)], [false, true]);
  // One of them speaks against the release, or something else is missing too.
  const bad = await resultsOf(t, { bend: (lab) => put(['runs', 0, 'seen'], 1)(lab.files['st69'] ?? {}) });
  assert.equal(mayGoOn(bad, true), false);
  assert.equal(mayGoOn(await resultsOf(t, { after: gone('rooms', 'st69', 'gates') }), true), false);
});

test('release_evidence: a service that this build leaves out is not asked for, with its reason', async (t) => {
  const leftOut = [{ id: 'two', reason: 'Its sign-in has moved' }];
  const services = (): ReturnType<Tree['services']> => ({ ids: ['one'], faults: [], leftOut });
  await blocks(t, 'directory', 'FAIL', { tree: { services } }, /leaves out other services/);
  const told = (reason: string): Change => ({
    tree: { services },
    bend: (lab) =>
      void Object.assign(lab.files['directory'] ?? {}, {
        ...{ rows: [{ id: 'one', faults: [] }], leftOut: [{ id: 'two', reason }] },
      }),
  });
  assert.deepEqual(openOf(await resultsOf(t, told('Its sign-in has moved'))), {});
  await blocks(t, 'directory', 'FAIL', told('Another reason'));
});

test('release_evidence: Notes rights require the permission text', async (t) => {
  const bend = (lab: Lab): void =>
    forNotes(CLIENT, BOT, ['com.apple.Notes'])(lab.files['entitlements'] ?? {});
  await blocks(t, 'permission-texts', 'FAIL', { bend }, /Notes/);
});

test('release_evidence: the Notes permission text requires both rights', async (t) => {
  const bend = (lab: Lab): void =>
    put(['apps', 'client', 'texts', FOR_NOTES.text], 'Why.')(lab.files['permission-texts'] ?? {});
  await blocks(t, 'permission-texts', 'FAIL', { bend }, /Notes/);
});

test('release_evidence: the chat app may hold what a bot needs for Notes, and need not', async (t) => {
  assert.deepEqual(openOf(await resultsOf(t)), {});
  const bend = (lab: Lab): void => {
    forNotes(CLIENT, BOT, ['com.apple.Notes'])(lab.files['entitlements'] ?? {});
    put(['apps', 'client', 'texts', FOR_NOTES.text], 'Why.')(lab.files['permission-texts'] ?? {});
  };
  assert.deepEqual(openOf(await resultsOf(t, { bend })), {});
});

test('release_evidence: a line stays one line, whatever the evidence says', () => {
  const said = lineOf({ id: 'x', what: 'y', state: 'FAIL', why: 'a\n::error::b\u001b[2J' });
  assert.equal(said, 'FAIL        x: y (a?::error::b?[2J)');
});

test('release_evidence: the fixed lists are those that signing and the apps have', () => {
  const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
  const us = { team: TEAM, prefix: PREFIX, repository: 'example/xinubot' };
  const valuesOf = (plist: string): object =>
    Object.fromEntries(
      [
        ...plist.matchAll(
          /<key>([^<]+)<\/key>\s*(?:(<true\/>)|<string>([^<]*)<\/string>|<array>([\s\S]*?)<\/array>)/g,
        ),
      ].map(([, key = '', yes, text, list = '']) => [
        key,
        yes !== undefined ? true : (text ?? [...list.matchAll(/<string>([^<]*)</g)].map((m) => m[1])),
      ]),
    );
  const oneOf = (seen: unknown, all: unknown[], why: string): void =>
    assert.ok(
      all.some((one) => isDeepStrictEqual(seen, one)),
      why,
    );
  for (const file of Object.keys(RIGHTS) as RightsFile[]) {
    if (file === 'none') continue;
    const folder = file === 'Release.entitlements' ? 'mac-client' : 'mac';
    const plist = filled(read(`apps/${folder}/Config/${file}`), us);
    oneOf(valuesOf(plist), rightsOf(file, TEAM, PREFIX), file);
  }
  const signed = [
    ...read('tools/src/host-app.ts').matchAll(
      /sign\(join\(app, '(Contents\/MacOS\/[\w-]+)'\), `\$\{o\.prefix\}\.(\w+)`(?:, '([\w.]+)')?\)/g,
    ),
  ].map(([, path = '', id = '', rights = 'none']) => [path, { id, rights }]);
  assert.ok(signed.length > 0);
  const ours = Object.entries(PROGRAMS.host).filter(([path]) => path.startsWith('Contents/MacOS/xinu-'));
  assert.deepEqual(Object.fromEntries(signed), Object.fromEntries(ours));

  const keys = (text: string): string[] => [...text.matchAll(/NS\w+UsageDescription/g)].map((m) => m[0]);
  assert.deepEqual(keys(read('apps/mac/Config/Info.plist')).sort(), [...PERMISSIONS.host].sort());
  const asked = keys(read('apps/mac-client/project.yml')).sort();
  oneOf(
    asked,
    textsOf('client').map((all) => [...all].sort()),
    asked.join(', '),
  );

  // A word that nobody uses any more would never be found, and the search would say nothing.
  const sources = globSync('apps/{mac,mac-client,shared}/**/*.swift', { cwd: ROOT }).map(read);
  for (const word of Object.values(STAND_INS).flat())
    assert.ok(
      sources.some((s) => s.includes(word)),
      word,
    );
});

test('release_evidence: the script answers no, line by line, when there is no evidence', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xinu-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const head = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const PATH = `${dirname(process.execPath)}${delimiter}${process.env['PATH'] ?? ''}`;
  const check = (publicJob: boolean, ...args: string[]) =>
    spawnSync(join(ROOT, 'scripts/release-check.sh'), args, {
      encoding: 'utf8',
      env: { ...process.env, PATH, GITHUB_ACTIONS: publicJob ? 'true' : '' },
    });
  const asks = (...args: string[]) => check(false, ...args);
  const inputs = [root, join(root, 'nothing'), TAG, head, 'example/xinubot'];
  const run = check(true, ...inputs);
  assert.deepEqual([run.status, run.stdout, run.stderr], [1, '', '']);
  const { status, stdout, stderr } = asks(...inputs);
  assert.equal(status, 1, stderr);
  const lines = stdout.trimEnd().split('\n');
  assert.equal(lines.length, REQUIREMENTS.length + 1);
  for (const id of [...IDS, 'release-json', 'host-build', 'client-build'])
    assert.equal(lines.filter((l) => l.startsWith(`NOT PROVEN  ${id}: `)).length, 1, id);
  assert.match(lines.at(-1) ?? '', /requirements block the release$/);
  assert.ok(!stdout.includes(root));

  for (const args of [[], [root, root, 'main', head, 'example/xinubot'], [root, root, TAG, 'HEAD', 'a/b']])
    assert.deepEqual([asks(...args).status, asks(...args).stdout], [2, '']);
});
