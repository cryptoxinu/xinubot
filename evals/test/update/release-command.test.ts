import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../../tools/src/lib.ts';
import { parsed } from '../../../tools/src/workflows.ts';
import { dependencyList } from '../../update/evidence-list.ts';
import { ourTree } from '../../update/evidence-tree.ts';
import { REQUIREMENTS } from '../../update/release-evidence.ts';
import { type Body, PREFIX, evidenceOf } from './evidence-fixture.ts';

/**
 * A made-up release, checked by the very command that ends the job `release_check`, from a checkout of its tag. Only the
 * proof of Sigstore has a stand-in, since nobody but GitHub can make one: `provenance.test.ts` is about that check.
 */
const [TAG, REPOSITORY] = ['mac-v9.8.7', 'example/xinubot'];
const git = (folder: string, ...args: string[]): string =>
  execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim();
const flowIn = (checkout: string, file: string): string =>
  readFileSync(join(checkout, '.github/workflows', file), 'utf8');

/** The commit that is tried here, in a folder of its own, with the packages that are installed. */
function checkoutOf(folder: string): string {
  mkdirSync(folder);
  git(folder, 'init', '--quiet');
  git(folder, 'fetch', '--quiet', '--depth', '1', ROOT, 'HEAD');
  git(folder, 'checkout', '--quiet', '--detach', 'FETCH_HEAD');
  for (const at of ['.', ...readdirSync(folder)]) {
    const from = join(at, 'node_modules');
    if (existsSync(join(ROOT, from))) symlinkSync(join(ROOT, from), join(folder, from));
  }
  const proof = join(folder, 'daemon/src/update/provenance.ts');
  const real = readFileSync(proof, 'utf8');
  const made = real.replace(
    'export const checkProvenance: ProvenanceCheck = (text, claimed) => {\n  try {\n',
    (start) =>
      `${start}    if (text !== JSON.stringify(claimed)) throw new TypeError('another claim');\n    return;\n`,
  );
  assert.notEqual(made, real);
  writeFileSync(proof, made);
  const us = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
  git(
    folder,
    ...us,
    'commit',
    '--quiet',
    '--no-verify',
    '-m',
    'a release',
    '--',
    'daemon/src/update/provenance.ts',
  );
  return git(folder, 'rev-parse', 'HEAD');
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
/** The files as `host_app` lays them, and all evidence of them. */
function lay(folder: string, commit: string, workflow: string): void {
  const [out, evidence] = [join(folder, 'out'), join(folder, 'evidence')];
  mkdirSync(out, { recursive: true });
  mkdirSync(evidence);
  const now = Date.now();
  const schemaVersion = ourTree.schemaVersion();
  const entryOf = (app: 'host' | 'client', image: string, byte: number): Body => {
    const bytes = Buffer.alloc(3_000, byte);
    const entry = {
      ...{ bundleId: `${PREFIX}.${app}`, version: TAG.slice('mac-v'.length), build: 7, commit },
      ...{ minMacos: '26.0', sha256: sha256(bytes), size: bytes.length, schemaVersion, notes: 'New.' },
    };
    const signer = `https://github.com/${REPOSITORY}/.github/workflows/release-mac.yml@refs/tags/${TAG}`;
    writeFileSync(join(out, image), bytes);
    const claimed = { digest: entry.sha256, repository: REPOSITORY, commit, signer };
    writeFileSync(join(out, `${image}.sigstore.json`), JSON.stringify(claimed));
    return entry;
  };
  const host = entryOf('host', 'Xinu-Host.dmg', 7);
  const clientMac = entryOf('client', 'Xinu-Bot.dmg', 9);
  writeFileSync(join(out, 'release.json'), JSON.stringify({ host, clientMac }));
  const list = dependencyList(ourTree);
  writeFileSync(join(out, 'dependencies.json'), JSON.stringify(list));
  const { ids, leftOut } = ourTree.services();
  const all = evidenceOf({
    ...{ commit, workflow, schemaVersion, packages: list.packages, document: ourTree.document() },
    ...{ ran: new Date(now - 3_600_000).toISOString(), files: ourTree.files, services: { ids, leftOut } },
  });
  const head = {
    ...{ v: 1, tag: TAG, commit, made: new Date(now).toISOString() },
    images: { host: host['sha256'], client: clientMac['sha256'] },
  };
  for (const [id, body] of Object.entries(all))
    writeFileSync(join(evidence, `${id}.json`), JSON.stringify({ ...head, ...body }));
}

interface Said {
  status: number | null;
  lines: string[];
}
/** The last step of the job, as a runner starts it. */
function asks(checkout: string, commit: string, file: string, folder: string): Promise<Said> {
  const { jobs } = parsed(flowIn(checkout, file)) as { jobs: Record<string, { steps: { run?: string }[] }> };
  const command = jobs['release_check']?.steps.at(-1)?.run ?? '';
  const env = {
    PATH: `${dirname(process.execPath)}${delimiter}/usr/bin${delimiter}/bin`,
    ...{ HOME: folder, TMPDIR: folder, RUNNER_TEMP: folder, GITHUB_REF_NAME: TAG, GITHUB_SHA: commit },
    GITHUB_REPOSITORY: REPOSITORY,
  };
  return new Promise((done, fail) => {
    const ran = spawn('/bin/bash', ['-e', '-c', command], { cwd: checkout, env });
    let said = '';
    for (const from of [ran.stdout, ran.stderr]) from.on('data', (b: Buffer) => (said += b.toString('utf8')));
    ran.on('error', fail);
    ran.on('close', (status) => done({ status, lines: said.trimEnd().split('\n') }));
  });
}
const openIn = ({ lines }: Said): string[] =>
  lines.flatMap((l) => /^(?:FAIL|NOT PROVEN) +([\w-]+): /.exec(l)?.[1] ?? []);

const [CHECK, SIGN] = ['release-offer.yml', 'release-mac.yml'];
/** What a release without this file is told, and the file. */
const FILES: readonly [string, string][] = [
  ...REQUIREMENTS.map(({ id }) => id)
    .filter((id) => !['source', 'release-json', 'host-build', 'client-build', 'workflows'].includes(id))
    .map((id): [string, string] => [id, `evidence/${id}.json`]),
  ['host-build', 'out/Xinu-Host.dmg'],
  ['host-build', 'out/Xinu-Host.dmg.sigstore.json'],
  ['client-build', 'out/Xinu-Bot.dmg'],
  ['client-build', 'out/Xinu-Bot.dmg.sigstore.json'],
];

test('release_command: a made-up release passes, and fails once for each item that is missing', async (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), 'xinu-release-command-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = join(root, 'checkout');
  const commit = checkoutOf(checkout);
  lay(join(root, 'whole'), commit, flowIn(checkout, SIGN));
  let count = 0;
  const without = (...gone: string[]): string => {
    const folder = join(root, `case-${String((count += 1))}`);
    cpSync(join(root, 'whole'), folder, { recursive: true });
    for (const file of gone) rmSync(join(folder, file));
    return folder;
  };

  const whole = await asks(checkout, commit, CHECK, without());
  assert.deepEqual([whole.status, openIn(whole)], [0, []], whole.lines.join('\n'));
  assert.equal(whole.lines.filter((l) => l.startsWith('pass ')).length, REQUIREMENTS.length);

  // Each one is a program of its own, so a few of them run beside each other.
  const waiting = [...FILES];
  const worker = async (): Promise<void> => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      const [id, file] = next;
      const said = await asks(checkout, commit, CHECK, without(file));
      assert.deepEqual([said.status, openIn(said)], [1, [id]], `${file}\n${said.lines.join('\n')}`);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);

  // The run that signs has nothing from the owner yet. It waits, and only for that.
  const [ROOMS, TRIALS] = ['evidence/rooms.json', 'evidence/st69.json'];
  const waits = await asks(checkout, commit, SIGN, without(ROOMS, TRIALS));
  assert.deepEqual([waits.status, openIn(waits)], [0, ['rooms', 'st69']], waits.lines.join('\n'));
  assert.match(waits.lines.at(-1) ?? '', /waiting for the hand trials\. Nothing is offered$/);
  const more = await asks(checkout, commit, SIGN, without(ROOMS, TRIALS, 'evidence/signature.json'));
  assert.deepEqual([more.status, openIn(more)], [1, ['signature', 'rooms', 'st69']]);

  // A checkout that is not the tag's says so.
  appendFileSync(join(checkout, 'tools/src/leak-rules.ts'), '\n');
  const changed = await asks(checkout, commit, CHECK, without());
  assert.deepEqual([changed.status, openIn(changed)], [1, ['source']]);
});
