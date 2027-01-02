import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';
import { type Picture, gather, lay } from '../../src/pictures.ts';
import { cleanEnv, scratchDir } from '../helpers.ts';

const ROOMS = 'apps/shared/Packages/XinuRooms/Tests/XinuRoomsTests/Pictures/phone';
const HOST = 'apps/mac/Packages/Permissions/Tests/Pictures/mac';
const RUNNER = 'Users/runner/work/xinubot/xinubot';
const ID = '72AFA75C-3B56-48BA-A4C4-7D63B22E8FFD';

function write(folder: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}

/** The folders of one job: the repository, what the tests laid down, the screens, and where all is sorted. */
function job(t: TestContext, look: Record<string, string>, screens: string[] = []) {
  const home = scratchDir(t);
  const at = { root: join(home, 'repo'), look: join(home, 'look'), screens: join(home, 'screens') };
  write(at.look, look);
  if (screens.length > 0) {
    const attachments = screens.map((name, i) => ({
      exportedFileName: String(i),
      suggestedHumanReadableName: name,
    }));
    write(at.screens, { 'manifest.json': JSON.stringify([{ attachments }, {}]) });
    write(at.screens, Object.fromEntries(screens.map((name, i) => [String(i), name])));
  }
  return { ...at, out: join(home, 'out') };
}

test('pictures: a page has one folder, and what differs lies beside its reference', (t) => {
  const at = job(t, {
    [`missing/${RUNNER}/${ROOMS}/held-largest-dark.png`]: 'new',
    [`differs/${RUNNER}/${ROOMS}/rooms-held-big-lamp-light.png`]: 'drawn',
    [`alike/${RUNNER}/${HOST}/first-light.png`]: 'same',
  });
  write(at.root, { [`${ROOMS}/rooms-held-big-lamp-light.png`]: 'kept' });
  const pictures = gather(at.root, at, at.out, 'shared-phone');
  assert.deepEqual(pictures, [
    {
      page: 'XinuRooms/held',
      file: 'phone-largest-dark.png',
      place: `${ROOMS}/held-largest-dark.png`,
      state: 'missing',
    },
    {
      page: 'XinuRooms/rooms-held-big-lamp',
      file: 'phone-light.png',
      place: `${ROOMS}/rooms-held-big-lamp-light.png`,
      state: 'differs',
    },
    { page: 'Permissions/first', file: 'mac-light.png', place: `${HOST}/first-light.png`, state: 'alike' },
  ]);
  const read = (path: string): string => readFileSync(join(at.out, path), 'utf8');
  assert.equal(read('XinuRooms/held/phone-largest-dark.png'), 'new');
  assert.equal(read('XinuRooms/rooms-held-big-lamp/phone-light.png'), 'drawn');
  assert.equal(read('XinuRooms/rooms-held-big-lamp/phone-light-reference.png'), 'kept');
  assert.equal(existsSync(join(at.out, 'Permissions/first/mac-light-reference.png')), false);
  assert.deepEqual(JSON.parse(read('parts/shared-phone.json')), pictures);
});

test('pictures: every reference of the repository has a page, and no two share a file', (t) => {
  const places = [ROOMS, HOST, 'apps/shared/Packages/XinuFeatures/Tests/XinuFeaturesTests/Pictures/mac'];
  const names = ['held-usual-dark', 'held-largest-dark', 'held-dark', 'large-light'];
  const at = job(
    t,
    Object.fromEntries(
      places.flatMap((p) => names.map((n) => [`missing/${RUNNER}/${p}/${n}.png`, `${p}/${n}`])),
    ),
  );
  const pictures = gather(at.root, at, at.out, 'one');
  assert.equal(new Set(pictures.map((p) => `${p.page}/${p.file}`)).size, places.length * names.length);
  for (const { page, file, place = '' } of pictures)
    assert.equal(`${readFileSync(join(at.out, page, file), 'utf8')}.png`, place);
});

test('pictures: a file from somewhere else is refused and not sorted by guess', (t) => {
  const at = job(t, { [`missing/${RUNNER}/apps/ios/held-dark.png`]: 'x' });
  assert.throws(() => gather(at.root, at, at.out, 'one'), /held-dark\.png: no place of a picture/);
});

test('pictures: the screens of the phone get their page by name, and those Xcode takes by itself are left out', (t) => {
  const at = job(t, {}, [
    `you_0_${ID}.png`,
    `largest-you_0_${ID}.png`,
    `light-largest-house-end_0_${ID}.png`,
    `dark-connections-page_0_${ID}.png`,
    `dark-connections-page_1_${ID}.png`,
    `camera refused_0_${ID}.png`,
    'UI Snapshot 2026-12-26 at 12.12.07 AM',
    `UI Snapshot 2026-12-26 at 12.12.07 AM_0_${ID}.png`,
    `App UI hierarchy for dev.example.xinubot_0_${ID}.phone`,
    `Debug description for "you.models" Any_0_${ID}.txt`,
  ]);
  const pictures = gather(at.root, at, at.out, 'phone-1-of-3');
  assert.deepEqual(
    pictures.map((p) => `${p.page}/${p.file}`),
    [
      'XinuPhone/you/phone.png',
      'XinuPhone/you/phone-largest.png',
      'XinuPhone/house-end/phone-largest-light.png',
      'XinuPhone/connections-page/phone-dark.png',
      'XinuPhone/connections-page/phone-dark-2.png',
      'XinuPhone/camera-refused/phone.png',
    ],
  );
  assert.ok(pictures.every((p) => p.state === 'screen' && p.place === undefined));
  assert.equal(
    readFileSync(join(at.out, 'XinuPhone/connections-page/phone-dark-2.png'), 'utf8').slice(0, 23),
    'dark-connections-page_1',
  );
});

test('pictures: a job without any says so, and one that never came is named', (t) => {
  const at = job(t, {});
  assert.deepEqual(gather(at.root, at, at.out, 'host'), []);
  const page = (): string => readFileSync(join(at.out, 'index.html'), 'utf8');
  assert.deepEqual(lay(at.out, ['host']), []);
  assert.doesNotMatch(page(), /Not here/);
  assert.deepEqual(lay(at.out, ['host', 'shared-mac']), ['shared-mac']);
  assert.match(page(), /Not here: shared-mac\./);
  // Not one job came: there is a page all the same, and it says it.
  const none = join(scratchDir(t), 'none');
  assert.deepEqual(lay(none, ['host']), ['host']);
  assert.match(readFileSync(join(none, 'index.html'), 'utf8'), /<h1>0 pictures/);
});

test('pictures: the overview shows what differs first, beside its reference', (t) => {
  const out = scratchDir(t);
  const picture = (page: string, state: Picture['state']): Picture => ({ page, file: 'mac-dark.png', state });
  const all = [
    picture('A/a', 'alike'),
    picture('B/b', 'screen'),
    picture('C/c', 'missing'),
    picture('D/d', 'differs'),
  ];
  write(out, {
    'parts/one.json': JSON.stringify(all.slice(0, 2)),
    'parts/two.json': JSON.stringify(all.slice(2)),
  });
  lay(out, ['one', 'two']);
  const page = readFileSync(join(out, 'index.html'), 'utf8');
  assert.deepEqual(
    [...page.matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1]),
    ['D/d', 'C/c', 'B/b', 'A/a'],
  );
  assert.deepEqual(
    [...page.matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) => m[1]),
    [
      'D/d/mac-dark.png',
      'D/d/mac-dark-reference.png',
      'C/c/mac-dark.png',
      'B/b/mac-dark.png',
      'A/a/mac-dark.png',
    ],
  );
});

interface Step {
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string | number>;
}
const jobs = (
  parse(readFileSync(join(ROOT, '.github/workflows/mac.yml'), 'utf8')) as {
    jobs: Record<
      string,
      { needs?: string[]; steps: Step[]; strategy?: { matrix: Record<string, string[]> } }
    >;
  }
).jobs;

test('pictures: the last job waits for the parts of all jobs that take pictures, by the names they give', () => {
  const parts = Object.entries(jobs).flatMap(([name, { steps, strategy }]) => {
    const taken = steps.filter((s) => s.uses === './.github/actions/pictures');
    if (taken.length === 0) return [];
    assert.equal(taken.length, 1, name);
    assert.ok(jobs['pictures']?.needs?.includes(name), `pictures waits for ${name}`);
    const [[key = '', values] = ['', ['']]] = Object.entries(strategy?.matrix ?? {});
    const part = String(taken[0]?.with?.['part']);
    return values.map((v) => part.replace(`\${{ matrix.${key} }}`, v).replaceAll('/', '-of-'));
  });
  const run = jobs['pictures']?.steps.find((s) => s.run?.includes('pictures.ts lay'))?.run ?? '';
  assert.deepEqual(run.trim().split(/\s+/).slice(4).sort(), parts.sort());
  assert.equal(parts.length, 15);
});

test('pictures: the step of a job sorts what is there, and says what went wrong without making the job red', (t) => {
  const { runs } = parse(readFileSync(join(ROOT, '.github/actions/pictures/action.yml'), 'utf8')) as {
    runs: { steps: Step[] };
  };
  const run = (look: Record<string, string>, tool: string) => {
    const home = scratchDir(t);
    write(home, { 'bin/xcrun': `#!/bin/bash\n${tool}\n`, output: '' });
    chmodSync(join(home, 'bin/xcrun'), 0o755);
    write(join(home, 'pictures'), look);
    const env = cleanEnv({
      PATH: `${join(home, 'bin')}:${process.env['PATH'] ?? ''}`,
      ...{
        RUNNER_TEMP: home,
        GITHUB_OUTPUT: join(home, 'output'),
        PART: 'phone-1/3',
        RESULTS: 'some.xcresult',
      },
    });
    const { status, stdout } = spawnSync('bash', ['-eo', 'pipefail', '-c', runs.steps[0]?.run ?? ''], {
      ...{ cwd: ROOT, env, encoding: 'utf8' },
    });
    assert.equal(status, 0);
    assert.equal(readFileSync(join(home, 'output'), 'utf8'), 'part=phone-1-of-3\n');
    return { said: stdout, list: join(home, 'sorted/parts/phone-1-of-3.json') };
  };
  const manifest = JSON.stringify([
    { attachments: [{ exportedFileName: 'a', suggestedHumanReadableName: `you_0_${ID}.png` }] },
  ]);
  // The seventh word of the command is the folder it writes to.
  const good = run({}, `mkdir -p "$7"; echo x > "$7/a"; echo '${manifest}' > "$7/manifest.json"`);
  assert.doesNotMatch(good.said, /::warning::/);
  assert.equal((JSON.parse(readFileSync(good.list, 'utf8')) as Picture[])[0]?.page, 'XinuPhone/you');
  // Tests that did not compile leave no result to take screens from.
  const none = run({}, 'exit 1');
  assert.match(none.said, /::warning::the screens of phone-1-of-3/);
  assert.equal(readFileSync(none.list, 'utf8'), '[]\n');
  const strange = run({ 'missing/some/where.png': 'x' }, 'exit 0');
  assert.match(strange.said, /::warning::the pictures of phone-1-of-3 could not be sorted/);
});

test('pictures: what the tests lay down is what the action sorts, and nothing is kept longer than three days', () => {
  const action = readFileSync(join(ROOT, '.github/actions/pictures/action.yml'), 'utf8');
  const swift = readFileSync(
    join(ROOT, 'apps/shared/Packages/Look/Sources/Look/Testing/LookPicture.swift'),
    'utf8',
  );
  for (const name of ['host', 'shared', 'mac_client']) {
    const step = jobs[name]?.steps.find((s) => /xcodebuild test /.test(s.run ?? ''));
    for (const [key, value] of [
      ['XINU_PICTURES', '${{ runner.temp }}/pictures'],
      ['XINU_PICTURES_ALL', '${{ env.ALL_PICTURES }}'],
    ] as const) {
      assert.equal(step?.env?.[`TEST_RUNNER_${key}`], value, name);
      assert.ok(swift.includes(`environment["${key}"]`), key);
    }
  }
  assert.match(action, /pictures\.ts gather "\$RUNNER_TEMP\/pictures"/);
  for (const state of ['missing', 'alike', 'differs']) assert.ok(swift.includes(`"${state}"`), state);
  // What the Mac app shows outside its window lies with the pages of the window, where `gather` looks for them.
  const outside = readFileSync(join(ROOT, 'apps/mac-client/Tests/PresencePictures.swift'), 'utf8');
  assert.ok(outside.includes('appending(path: "screen/XinuMac")'));
  const phone = jobs['phone']?.steps ?? [];
  const bundle = phone.find((s) => s.uses === './.github/actions/pictures')?.with?.['results'];
  assert.equal(bundle, '${{ runner.temp }}/phone.xcresult');
  assert.ok(phone.some((s) => s.run?.includes('-resultBundlePath "$RUNNER_TEMP/phone.xcresult"')));

  const { runs } = parse(action) as { runs: { steps: Step[] } };
  const kept = [...runs.steps, ...(jobs['pictures']?.steps ?? [])].filter((s) =>
    s.uses?.startsWith('actions/upload-artifact@'),
  );
  assert.deepEqual(
    kept.map((s) => s.with?.['retention-days']),
    [3, 3],
  );
});
