import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { type Outside, prefixOf, sitting } from '../../src/owner-setup/sitting.ts';
import { scratchDir } from '../helpers.ts';
import { AppleStandIn, GitHubStandIn, ISSUER, TEAM } from './stand-ins.ts';

const PREFIX = 'io.github.someone.thebot';
const MODEL_KEYS = { Anthropic: 'sk-ant-invented-000000', OpenAI: 'sk-invented-0000000000' };

/** A person with two new key files, and an older one that is for something else. */
async function lab(t: TestContext) {
  const [apple, github, dir] = [await AppleStandIn.start(t), new GitHubStandIn(), scratchDir(t)];
  const companies = createServer((q, a) => {
    const key = q.headers['x-api-key'] ?? q.headers.authorization?.slice(7);
    a.writeHead(Object.values(MODEL_KEYS).includes(String(key)) ? 200 : 401).end('{}');
  });
  await new Promise<void>((go) => companies.listen(0, '127.0.0.1', go));
  t.after(() => companies.close());
  const at = `http://127.0.0.1:${(companies.address() as AddressInfo).port}`;
  const downloads = join(dir, 'Downloads');
  mkdirSync(downloads);
  writeFileSync(join(downloads, 'AuthKey_SETUP00001.p8'), apple.key('SETUP00001', true));
  writeFileSync(join(downloads, 'AuthKey_UPLOAD0001.p8'), apple.key('UPLOAD0001', false));
  writeFileSync(
    join(downloads, 'AuthKey_NOTICES001.p8'),
    readFileSync(join(downloads, 'AuthKey_SETUP00001.p8')),
  );
  const said: string[] = [];
  const opened: string[] = [];
  const outside: Outside = {
    ...{ gh: github.gh, downloads, folder: join(dir, 'setup') },
    say: (line) => void said.push(line),
    ask: (q) => Promise.resolve(q.startsWith('Issuer') ? ` ${ISSUER}\n` : ''),
    hidden: (q) => Promise.resolve(q.startsWith('Anthropic') ? MODEL_KEYS.Anthropic : MODEL_KEYS.OpenAI),
    open: (what) => void opened.push('page' in what ? what.page : what.file),
    // While the program waits the person makes the app and hands in the request.
    sleep: () => {
      if (apple.of('apps').length === 0) apple.add('apps', { bundleId: `${PREFIX}.phone` });
      const request = opened.find((f) => f.endsWith('developer-id.certSigningRequest'));
      if (request !== undefined && !apple.of('certificates').some((c) => c.attributes['byHand']))
        Object.assign(apple.sign(readFileSync(request, 'utf8'), 'DEVELOPER_ID_APPLICATION_G2').attributes, {
          byHand: true,
        });
      return Promise.resolve();
    },
    at: { apple: apple.url, anthropic: at, openai: at },
  };
  return { apple, github, outside, said, opened, downloads };
}
/** As it is expected of Apple today. */
const strict: AppleStandIn['refuses'] = (type, a) => {
  if (a['certificateType'] === 'DEVELOPER_ID_APPLICATION_G2')
    return [403, 'FORBIDDEN_ERROR', 'Only the Account Holder'];
  if (type === 'bundleIdCapabilities' && a['capabilityType'] === 'USERNOTIFICATIONS_TIMESENSITIVE')
    return [409, 'ENTITY_ERROR', 'not a valid value'];
  return undefined;
};

test('owner-setup: one sitting makes all that the workflows ask for, and leaves no key behind', async (t) => {
  const x = await lab(t);
  x.apple.refuses = strict;
  x.apple.ticked = ['USERNOTIFICATIONS_TIMESENSITIVE'];
  await sitting(x.outside);

  const { secrets } = x.github;
  // Every secret that a workflow with an environment reads, but the two model keys that are not used now.
  const read = ['live', 'testflight', 'release-mac'].flatMap((file) => {
    const text = readFileSync(join(ROOT, '.github', 'workflows', `${file}.yml`), 'utf8');
    return [...text.matchAll(/secrets\.(XINU_\w+)/g)].map((m) => `${file.replace('-mac', '')}/${m[1]}`);
  });
  const missing = [...new Set(read)].filter((name) => !secrets.has(name));
  assert.deepEqual(missing, ['live/XINU_LIVE_GOOGLE_KEY', 'live/XINU_LIVE_AMBIENT_KEY']);
  assert.equal(secrets.size, 3 + 10 + 9);
  assert.match(secrets.get('live/XINU_SENTINEL') ?? '', /^[0-9a-f]{64}$/);
  assert.equal(secrets.get('live/XINU_SENTINEL'), secrets.get('release/XINU_SENTINEL'));
  assert.deepEqual([secrets.get('release/XINU_TEAM'), secrets.get('testflight/XINU_PREFIX')], [TEAM, PREFIX]);
  assert.equal(secrets.get('testflight/XINU_STORE_KEY_ID'), 'UPLOAD0001', 'never the key that may do all');

  // The certificate and its key come out of the file with the password that lies beside it.
  const dir = scratchDir(t);
  writeFileSync(join(dir, 'in'), Buffer.from(secrets.get('release/XINU_DEVELOPER_ID') ?? '', 'base64'));
  const out = execFileSync(
    '/usr/bin/openssl',
    ['pkcs12', '-in', join(dir, 'in'), '-nodes', '-passin', 'stdin'],
    { input: secrets.get('release/XINU_DEVELOPER_ID_PASSWORD'), encoding: 'utf8', stdio: 'pipe' },
  );
  assert.match(out, /BEGIN CERTIFICATE[^]*BEGIN (RSA )?PRIVATE KEY|PRIVATE KEY[^]*BEGIN CERTIFICATE/);

  assert.ok(x.apple.requests.every((r) => /^(GET|POST) /.test(r)));
  assert.equal(x.apple.of('certificates').length, 2);
  assert.equal(x.apple.of('betaTesters')[0]?.attributes['email'], 'holder@example.com');
  const words = [...x.said, ...x.github.calls.flat()].join('\n');
  const values = [...secrets].filter(([name]) => !/PREFIX|TEAM|KEY_ID/.test(name)).map(([, v]) => v);
  assert.ok(
    values.every((v) => !words.includes(v)),
    'no value is shown or stands in an argument',
  );
  assert.equal(existsSync(x.outside.folder), false);
  assert.deepEqual(
    ['SETUP00001', 'UPLOAD0001', 'NOTICES001'].map((id) => existsSync(join(x.downloads, `AuthKey_${id}.p8`))),
    [false, false, true],
    'a key for something else is left alone',
  );
});

test('owner-setup: where Apple allows more, there is less to do by hand', async (t) => {
  const x = await lab(t);
  await sitting(x.outside);
  assert.deepEqual(x.opened, ['https://appstoreconnect.apple.com/apps']);
});

test('owner-setup: a name that is taken stops it before anything is made', async (t) => {
  const x = await lab(t);
  x.apple.add('bundleIds', { identifier: `${PREFIX}.host`, name: 'Another App' });
  await assert.rejects(sitting(x.outside), /is taken by "Another App"/);
  assert.ok(x.apple.requests.every((r) => r.startsWith('GET ')));
  // A longer name of another app is not ours, and in nobody's way.
  const y = await lab(t);
  y.apple.add('bundleIds', { identifier: `${PREFIX}.phone.other`, name: 'Another App' });
  await sitting(y.outside);
  assert.equal(y.apple.of('bundleIds').length, 4);
});

test('owner-setup: too many certificates stop it, and the owner is told to revoke none', async (t) => {
  const x = await lab(t);
  x.apple.refuses = (type) =>
    type === 'certificates' ? [409, 'ENTITY_ERROR', 'You already have a current one'] : undefined;
  await assert.rejects(sitting(x.outside), /Revoke none/);
  assert.ok(existsSync(join(x.downloads, 'AuthKey_SETUP00001.p8')), 'the keys are needed for the next try');
});

test('owner-setup: started again it goes on, and makes nothing twice', async (t) => {
  const x = await lab(t);
  const sleep = x.outside.sleep.bind(x.outside);
  x.outside.sleep = () => Promise.reject(new Error('the lid was closed'));
  await assert.rejects(sitting(x.outside), /the lid was closed/);
  const before = x.apple.of('certificates').length;
  x.outside.sleep = sleep;
  x.outside.hidden = () => Promise.reject(new Error('the model keys are there already'));
  await sitting(x.outside);
  assert.deepEqual(
    [before, x.apple.of('certificates').length, x.apple.of('bundleIds').length, x.github.rulesets.length],
    [2, 2, 3, 2],
  );
});

test('owner-setup: no secret goes into a room that is not locked', async (t) => {
  const x = await lab(t);
  x.github.isDeaf = true;
  await assert.rejects(sitting(x.outside), /not locked/);
  assert.equal(x.github.secrets.size, 0);
  const y = await lab(t);
  y.github.isAdmin = false;
  await assert.rejects(sitting(y.outside), /gh auth login/);
});

test('owner-setup: both keys have to be there, each with its own rights', async (t) => {
  const x = await lab(t);
  const upload = x.apple.keys.get('UPLOAD0001') ?? assert.fail();
  upload.isAdmin = true;
  await assert.rejects(sitting(x.outside), /Found: 2 and 0/);
  assert.throws(() => prefixOf('some one/x'), /cannot be a name/);
});

test('owner-setup: it runs in a terminal alone', () => {
  const main = join(ROOT, 'tools', 'src', 'owner-setup', 'main.ts');
  const { status, stderr } = spawnSync(process.execPath, [main], { input: '', encoding: 'utf8' });
  assert.deepEqual([status, /in Terminal/.test(stderr)], [1, true]);
});

test(
  'owner-setup: the keychain of a Mac takes the packed certificate',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const x = await lab(t);
    await sitting(x.outside);
    const dir = scratchDir(t);
    const [file, chain] = [join(dir, 'in.p12'), join(dir, 'x.keychain-db')];
    writeFileSync(file, Buffer.from(x.github.secrets.get('testflight/XINU_DISTRIBUTION') ?? '', 'base64'));
    const password = x.github.secrets.get('testflight/XINU_DISTRIBUTION_PASSWORD') ?? '';
    execFileSync('/usr/bin/security', ['create-keychain', '-p', 'x', chain]);
    t.after(() => execFileSync('/usr/bin/security', ['delete-keychain', chain]));
    const said = execFileSync('/usr/bin/security', ['import', file, '-k', chain, '-P', password], {
      encoding: 'utf8',
    });
    assert.match(said, /1 identity imported|imported/);
  },
);
