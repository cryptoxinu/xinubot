import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ReleaseEntry } from '../../../proto/gen/ts/index.ts';
import { because } from '../../../daemon/src/update/release.ts';
import { type Asked, type CheckRun, checkRelease } from '../../update/release-check.ts';

const COMMIT = 'c0'.repeat(20);
const IMAGE = Buffer.alloc(300_000, 7);
const CLIENT = Buffer.alloc(200_000, 9);
const run = (more: Partial<CheckRun> = {}): CheckRun => ({
  ...{ status: 'completed', conclusion: 'success', started_at: '2027-01-02T00:00:00Z' },
  app: { slug: 'github-actions' },
  ...more,
});

interface Change {
  entry?: Partial<ReleaseEntry>;
  image?: Buffer;
  /** Of the chat app. Null: release.json does not name it. */
  client?: Partial<ReleaseEntry> | null;
  clientImage?: Buffer;
  mac?: CheckRun[];
  asked?: Partial<Asked>;
}
/** The files as `host_app` lays them, with one thing changed, and the lines that fail then. */
async function wrongOf(t: TestContext, change: Change = {}): Promise<Record<string, string>> {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-release-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const host: ReleaseEntry = {
    ...{ bundleId: 'org.example.host', version: '1.2.0', build: 7, commit: COMMIT, size: IMAGE.length },
    ...{ sha256: createHash('sha256').update(IMAGE).digest('hex'), minMacos: '26.0', notes: 'New.' },
    ...change.entry,
  };
  const sha256 = createHash('sha256').update(CLIENT).digest('hex');
  const client = { ...host, bundleId: 'org.example.client', sha256, size: CLIENT.length, ...change.client };
  const list = change.client === null ? { host } : { host, clientMac: client };
  writeFileSync(join(folder, 'release.json'), JSON.stringify(list));
  writeFileSync(join(folder, 'Xinu-Bot.dmg'), change.clientImage ?? CLIENT);
  writeFileSync(join(folder, 'Xinu-Bot.dmg.sigstore.json'), 'the proof');
  writeFileSync(join(folder, 'Xinu-Host.dmg'), change.image ?? IMAGE);
  writeFileSync(join(folder, 'Xinu-Host.dmg.sigstore.json'), 'the proof');
  const lines = await checkRelease({
    ...{ folder, repository: 'example/xinubot', tag: 'mac-v1.2.0', commit: COMMIT },
    runsOf: (gate) => Promise.resolve(gate === 'mac' ? (change.mac ?? [run()]) : [run()]),
    // The claim is what an installed Xinu Host makes of the entry. The check itself is of `provenance.test.ts`.
    proves(proof, claimed) {
      const signer =
        'https://github.com/example/xinubot/.github/workflows/release-mac.yml@refs/tags/mac-v1.2.0';
      assert.deepEqual([proof, claimed.signer, claimed.commit], ['the proof', signer, COMMIT]);
    },
    ...change.asked,
  });
  assert.equal(lines.length, 5);
  return Object.fromEntries(lines.flatMap((l) => (l.wrong === undefined ? [] : [[l.what, l.wrong]])));
}
const LIST = 'release.json is of this tag and commit';
const TAKES = 'an installed Xinu Host takes the build';
const CHAT = 'the chat app for the Mac is of the same build';
const UNKNOWN = { [TAKES]: 'nobody knows which build it is', [CHAT]: 'nobody knows which build it is' };

test('release_check: a release that an installed Xinu Host takes passes every line', async (t) => {
  assert.deepEqual(await wrongOf(t), {});
  // A draft was red on this commit before it was marked ready, and another app may say what it likes.
  const before = run({ conclusion: 'failure', started_at: '2027-01-01T00:00:00Z' });
  const other = run({ conclusion: 'failure', started_at: '2027-01-03T00:00:00Z', app: { slug: 'other' } });
  assert.deepEqual(await wrongOf(t, { mac: [before, run(), other] }), {});
});

test('release_check: each line broken alone is named', async (t) => {
  const mac = 'the check "mac" of the commit';
  assert.deepEqual(await wrongOf(t, { mac: [] }), { [mac]: 'it never ran on this commit' });
  assert.deepEqual(await wrongOf(t, { mac: [run({ app: { slug: 'other' } })] }), {
    [mac]: 'it never ran on this commit',
  });
  const waits = run({ status: 'queued', conclusion: null, started_at: null });
  assert.deepEqual(await wrongOf(t, { mac: [run(), waits] }), { [mac]: 'it has not ended yet' });
  const red = run({ conclusion: 'failure', started_at: '2027-01-03T00:00:00Z' });
  assert.deepEqual(await wrongOf(t, { mac: [run(), red] }), { [mac]: 'it ended with failure' });

  assert.deepEqual(await wrongOf(t, { entry: { version: '1.3.0' } }), {
    [LIST]: 'it names version 1.3.0',
    ...UNKNOWN,
  });
  assert.deepEqual(await wrongOf(t, { entry: { commit: 'd1'.repeat(20) } }), {
    [LIST]: 'it names another commit',
    ...UNKNOWN,
  });
  assert.deepEqual(await wrongOf(t, { entry: { sha256: 'no digest' } }), {
    [LIST]: 'What lies there is no release of Xinu Bot.',
    ...UNKNOWN,
  });

  const another = 'The download is not the build that you signed for.';
  assert.deepEqual(await wrongOf(t, { image: Buffer.alloc(IMAGE.length, 8) }), { [TAKES]: another });
  assert.deepEqual(await wrongOf(t, { image: Buffer.concat([IMAGE, IMAGE]) }), { [TAKES]: another });
  const proves = (): never => {
    throw because('no_provenance', 'bad_signature');
  };
  const unproven = await wrongOf(t, { asked: { proves } });
  assert.deepEqual(Object.keys(unproven), [TAKES, CHAT]);
  for (const why of Object.values(unproven))
    assert.ok(why.startsWith('Nothing proves that the download was built by'), why);
});

test('release_check: the chat app is held to its entry, and to the build of Xinu Host', async (t) => {
  assert.deepEqual(await wrongOf(t, { client: null }), { [CHAT]: 'release.json does not name it' });
  const others = [{ build: 8 }, { version: '1.1.0' }, { commit: 'd1'.repeat(20) }];
  for (const client of others)
    assert.deepEqual(await wrongOf(t, { client }), { [CHAT]: 'it is another build than Xinu Host' });
  const clientImage = Buffer.alloc(CLIENT.length, 8);
  const why = 'the image is not the one that release.json names';
  assert.deepEqual(await wrongOf(t, { clientImage }), { [CHAT]: why });
  assert.deepEqual(await wrongOf(t, { client: { size: 1 } }), { [CHAT]: why });
});
