import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { layKit } from '../../src/install-kit.ts';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';

interface Flow {
  jobs: Record<string, { steps: { run?: string }[] }>;
}

test('release-signing: a run that fails leaves the keychain search list as it was', (t) => {
  const root = scratchDir(t);
  const flow = parse(readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8')) as Flow;
  const script = flow.jobs['host_app']?.steps.find((s) => s.run?.includes('create-keychain'))?.run;
  assert.ok(script);
  const list = join(root, 'list');
  const before = '/a b/login.keychain-db\n/c/other.keychain-db\n';
  writeFileSync(list, before);
  // A stand-in that keeps the list in a file, so no keychain of this account is touched.
  const security = join(root, 'security');
  writeFileSync(
    security,
    `#!/bin/bash
[ "$1" = list-keychains ] || exit 0
if [ "\${4-}" != -s ]; then exec sed -e 's/^/    "/' -e 's/$/"/' '${list}'; fi
shift 4
printf '%s\\n' "$@" | tee '${list}' >> '${list}.all'
`,
  );
  chmodSync(security, 0o755);
  // There is no app to sign, so it ends right after it has changed the list.
  const env = { PATH: `${root}:/usr/bin:/bin`, RUNNER_TEMP: root, CERTIFICATE: '', CERTIFICATE_PASSWORD: '' };
  const r = spawnSync('/bin/bash', ['-c', script], {
    env: { ...env, PROFILE: '', CLIENT_PROFILE: '', NOTARY_KEY: '', TEAM: 'TEAM', PREFIX: 'org.example' },
    encoding: 'utf8',
  });
  assert.notEqual(r.status, 0);
  assert.match(readFileSync(`${list}.all`, 'utf8'), /release\.keychain-db/, r.stderr);
  assert.equal(readFileSync(list, 'utf8'), before);
});

test('release-signing: the names of the builder are secrets of the one job that signs', () => {
  const source = readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8');
  // A variable stands in the public log as it is.
  assert.doesNotMatch(source, /\bvars\./);
  const { jobs } = parse(source) as Flow & { jobs: Record<string, { needs?: string | string[] }> };
  const naming = Object.entries(jobs).filter(([, job]) => /XINU_(TEAM|PREFIX)/.test(JSON.stringify(job)));
  assert.deepEqual(
    naming.map(([id]) => id),
    ['host_app'],
  );
  // And nothing is signed before the app has come up in a trial and in a rescue, and was asked the questions of memory.
  assert.deepEqual(jobs['host_app']?.needs, [
    ...['host_app_build', 'host_app_questions', 'mac_client_build', 'directory_probe'],
  ]);
  const asked = (jobs['host_app_questions']?.steps ?? []).map((s) => s.run ?? '').join('\n');
  for (const what of ['update', 'memory'])
    assert.ok(asked.includes(`node evals/${what}/built-app.ts "`), what);
});

test('release-signing: what an installed Xinu Host fetches is what the job lays at the tag', () => {
  const source = readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8');
  const { jobs } = parse(source) as Flow;
  const all = (job: string): string => (jobs[job]?.steps ?? []).map((s) => s.run ?? '').join('\n');
  const fetch = readFileSync(join(ROOT, 'daemon/src/update/fetch.ts'), 'utf8');
  const name = (of: string): string => new RegExp(`const ${of} = '([^']+)'`).exec(fetch)?.[1] ?? '';
  const [image, list] = [name('IMAGE'), name('MANIFEST')];
  assert.ok(image !== '' && list !== '');
  assert.match(fetch, /PROOF = `\$\{IMAGE\}\.sigstore\.json`/);
  assert.match(fetch, /releases\/download\/mac-v\$\{r\.version\}\//);
  for (const laid of [
    `image="$out/${image}"`,
    `> "$out/${list}"`,
    `"$RUNNER_TEMP/out/$name.dmg.sigstore.json"`,
  ])
    assert.ok(all('host_app').includes(laid), laid);
  assert.match(
    all('host_app'),
    new RegExp(`for name in ${image.replace('.dmg', '')} Xinu-Bot; do cp "\\$PROOF"`),
  );
  assert.match(all('publish'), /gh release create "\$GITHUB_REF_NAME" --draft .*"\$RUNNER_TEMP"\/out\/\*$/ms);
  // And the app is told to look there.
  assert.match(all('host_app'), /XINU_REPOSITORY = %s\\n' "\$TEAM" "\$PREFIX" "\$GITHUB_REPOSITORY"/);
});

test('release-kit: what gets the password of an administrator is signed and looked at by Apple, all of it', (t) => {
  const root = scratchDir(t);
  const at = (...p: string[]): string => join(root, ...p);
  for (const d of ['bin', 'in', 'tmp', 'apps/mac/Config', 'app/Xinu Host.app', 'app/Xinu Bot.app'])
    mkdirSync(at(d), { recursive: true });
  // Each program of a Mac writes down how it was asked, and makes the files that the next one needs.
  const program = (name: string, text = ''): void => {
    writeFileSync(at('bin', name), `#!/bin/bash\necho "${name} $*" >> '${at('log')}'\n${text}\n`);
    chmodSync(at('bin', name), 0o755);
  };
  for (const name of ['security', 'codesign', 'ditto']) program(name);
  program(
    'node',
    `case "$1 $2" in *host-app.ts\\ entry) echo '{"host":1}' ;; *client-app.ts\\ entry) echo '{"clientMac":2}' ;; esac`,
  );
  program(
    'hdiutil',
    `(cd "\${@: -2:1}" && find . -type f | sort | sed 's/^/holds /') >> '${at('log')}'; : > "\${@: -1}"`,
  );
  program('xcrun', `[ "$1 $2" != 'notarytool submit' ] || echo '{"status":"Accepted","id":"1"}'`);
  writeFileSync(at('gh'), 'gh');
  layKit(at('Xinu Install'), { program: at('gh'), licence: at('gh') });
  const pack = (tar: string, folder: string, name: string): unknown =>
    execFileSync('tar', ['-C', folder, '-cf', at('in', tar), name]);
  pack('host-unsigned.tar', at('app'), 'Xinu Host.app');
  pack('client-unsigned.tar', at('app'), 'Xinu Bot.app');
  pack('install-kit.tar', root, 'Xinu Install');
  writeFileSync(at('in', 'dependencies.json'), '{"packages":[]}');

  const flow = parse(readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8')) as Flow;
  const script = flow.jobs['host_app']?.steps.find((s) => s.run?.includes('create-keychain'))?.run ?? '';
  const env = { PATH: `${at('bin')}:/usr/bin:/bin`, RUNNER_TEMP: root, TMPDIR: at('tmp'), TEAM: 'TEAM' };
  const secrets = {
    CERTIFICATE: '',
    CERTIFICATE_PASSWORD: '',
    PROFILE: '',
    CLIENT_PROFILE: '',
    NOTARY_KEY: '',
    PREFIX: 'org.example',
  };
  const more = { NOTARY_KEY_ID: 'id', NOTARY_ISSUER: 'issuer', GITHUB_REPOSITORY: 'example/xinubot' };
  const r = spawnSync('/bin/bash', ['-c', script], {
    ...{ cwd: root, encoding: 'utf8', env: { ...env, ...secrets, ...more } },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);

  // Nothing beside the three images can be started. The dependency list goes out with them.
  assert.deepEqual(readdirSync(at('out')).sort(), [
    ...['Xinu-Bot.dmg', 'Xinu-Host.dmg', 'Xinu-Install.dmg'],
    ...['dependencies.json', 'release.json'],
  ]);
  assert.deepEqual(JSON.parse(readFileSync(at('out/release.json'), 'utf8')), { host: 1, clientMac: 2 });
  const log = readFileSync(at('log'), 'utf8').split('\n');
  // Apple looks at each app before it goes into its image, and at the image.
  for (const [file, app, image] of [
    ['app.zip', 'Xinu Host.app', 'Xinu-Host.dmg'],
    ['client.zip', 'Xinu Bot.app', 'Xinu-Bot.dmg'],
  ] as const) {
    const order = [
      `-app.ts sign .*/${app} --profile .*\\.provisionprofile$`,
      `^xcrun notarytool submit .*/${file} --wait `,
      `^xcrun stapler staple .*/${app}$`,
      `^hdiutil create .*${image}$`,
      `^xcrun notarytool submit .*/${image} --wait `,
      `^xcrun stapler staple .*/${image}$`,
    ].map((line) => log.findIndex((said) => new RegExp(line).test(said)));
    assert.ok(!order.includes(-1), `${app}: ${order.join(' ')}`);
    assert.deepEqual(
      order.toSorted((a, b) => a - b),
      order,
      app,
    );
  }
  const kit = log.findIndex((line) => line.startsWith('hdiutil create') && line.endsWith('Xinu-Install.dmg'));
  assert.match(
    log[kit - 1] ?? '',
    /^codesign --force --sign Developer ID Application --options runtime .*\/bin\/gh$/,
  );
  const holds = log.slice(kit + 1).filter((line) => line.startsWith('holds '));
  for (const file of [
    'bin/gh',
    'scripts/home-setup.sh',
    'scripts/install-mac.sh',
    'scripts/verify-release.sh',
  ])
    assert.ok(holds.includes(`holds ./${file}`), file);
  assert.ok(holds.includes('holds ./apps/mac/Config/Identity.local.xcconfig'));
  // The whole image, so no script in it can be another one.
  const then = log.slice(kit + 1).filter((line) => line.includes('Xinu-Install.dmg'));
  assert.equal(then.length, 3, then.join('\n'));
  assert.match(then[0] ?? '', /^codesign --sign Developer ID Application --timestamp /);
  assert.match(then[1] ?? '', /^xcrun notarytool submit .* --wait /);
  assert.match(then[2] ?? '', /^xcrun stapler staple /);
});

test('release-kit: the owner sees who made it before the first script starts', () => {
  const STARTS = /scripts\/[\w-]+\.sh"? (?:--|<|Xinu-Host)/;
  const page = readFileSync(join(ROOT, 'docs/operations/set-up-once.md'), 'utf8');
  const look = page.indexOf(
    '\nspctl --assess --type open --context context:primary-signature -vv Xinu-Install.dmg && ',
  );
  assert.ok(look > 0);
  // macOS opens it only when it has no objection.
  assert.match(
    page.slice(look + 1).split('\n')[0] ?? '',
    /&& hdiutil attach .* -mountpoint kit Xinu-Install\.dmg$/,
  );
  const first = page.search(STARTS);
  assert.ok(first > look, page.slice(first, first + 80));
  // The Team ID comes from Apple, for a release could say anything of itself.
  const between = page.slice(look, first);
  assert.match(between, /source=Notarized Developer ID/);
  assert.match(between, /Team ID[^]*developer\.apple\.com\/account/);
  // The other page that starts one of them sends its reader there first.
  const shared = readFileSync(join(ROOT, 'docs/operations/shared-mac.md'), 'utf8');
  const sent = shared.search(/look who made it, as `set-up-once\.md` says/);
  assert.ok(sent > 0 && shared.search(STARTS) > sent);
  for (const text of [page, shared])
    for (const line of text.split('\n').filter((x) => STARTS.test(x)))
      assert.match(line, /bash kit\/scripts\//);
});
