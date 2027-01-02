import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { TryChild, wayIn } from '../../src/try/child.ts';
import { tryProfile } from '../../src/try/profile.ts';
import { tryModules } from '../../src/try/modules.ts';
import { noHost } from '../../src/try/no-host.ts';
import { OF_A_TRY, macAsks } from '../support/mac-asks.ts';
import { killOnEnd, onEnd } from '../support/on-end.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { shipped } from '../support/shipped.ts';
import type { Ask } from '../support/try-probe.ts';

const REPO = join(import.meta.dirname, '..', '..', '..');

/** What the probe could do, and how often somebody was reached meanwhile. */
async function probe(
  t: TestContext,
  bare: boolean,
): Promise<{ could: Record<string, boolean>; reached: number }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'xd-')));
  onEnd(t, () => rmSync(root, { recursive: true, force: true }));
  const [data, outside] = [join(root, 'data'), join(root, 'outside')];
  for (const folder of [data, outside]) mkdirSync(folder);
  writeFileSync(join(outside, 'secret'), 'x');
  let reached = 0;
  const page = createServer((_, res) => res.end('x'));
  page.on('connection', () => (reached += 1));
  page.listen(0, '127.0.0.1');
  const [door, socket] = [join(root, 'model.sock'), join(root, 'other.sock')];
  const doors = [door, socket].map((path) => createServer().listen(path));
  const udp = createSocket('udp4');
  udp.on('message', () => (reached += 1));
  udp.bind(0, '127.0.0.1');
  await Promise.all([...[page, ...doors].map((s) => once(s, 'listening')), once(udp, 'listening')]);
  onEnd(t, () => {
    for (const s of [page, ...doors]) s.close();
    udp.close();
  });
  const other = spawn('/bin/sleep', ['600']);
  killOnEnd(t, other);
  const otherwise = join('/System/Volumes/Data', outside);
  const ask: Ask = {
    ...{ port: (page.address() as AddressInfo).port, udpPort: udp.address().port },
    ...{ socket, pid: other.pid ?? 0, outside },
    ...(existsSync(otherwise) ? { otherwise } : {}),
  };
  writeFileSync(join(data, 'ask.json'), JSON.stringify(ask));
  const child = new TryChild({
    ...{ data, door, key: 'ab12', version: '1.0.0', clock: systemClock },
    program: {
      ...{ main: join(REPO, 'daemon', 'test', 'support', 'try-probe.ts'), folder: REPO },
      ...(bare ? { bare: true } : {}),
    },
  });
  onEnd(t, () => child.end());
  await child.ended;
  return {
    could: JSON.parse(readFileSync(join(data, 'said.json'), 'utf8')) as Record<string, boolean>,
    reached,
  };
}

test(
  'try.walls: in its sandbox a try-out reaches its own folder and its door, and nothing else at all',
  ON_MAC,
  async (t) => {
    const without = await probe(t, true);
    assert.deepEqual(
      Object.entries(without.could).filter(([, could]) => !could),
      [],
      'the probe itself is wrong, as this works without a sandbox',
    );
    assert.ok(without.reached >= 4);
    const { could, reached } = await probe(t, false);
    assert.deepEqual(
      Object.entries(could).flatMap(([name, did]) => (did ? [name] : [])),
      ['own folder', 'the door', 'its way in'],
    );
    assert.equal(reached, 0);
  },
);

test(
  'try.walls: no service of the Mac answers in the sandbox, no socket opens, and nothing of it can stay behind',
  ON_MAC,
  (t) => {
    const mac = macAsks(t);
    const data = join(mac.root, 'data');
    mkdirSync(data);
    const outside = mac.outside(data);
    t.diagnostic(`outside: ${outside.join(', ')}`);
    for (const what of [
      ...['com.apple.SecurityServer', 'com.apple.cfprefsd.daemon', 'com.apple.logd', 'the log of the system'],
      ...['the service for names', 'a packet', 'memory for others', 'a second process'],
      ...['memory of the system', 'the program of a part of macOS', ...OF_A_TRY],
    ])
      assert.ok(
        outside.includes(what),
        `the probe itself is wrong, as this works without a sandbox: ${what}`,
      );
    mkdirSync(data);
    const rules = tryProfile({
      runtime: { program: mac.python, libraries: [mac.library] },
      ...{ program: join(mac.root, 'program'), data, door: join(mac.root, 'model.sock') },
      way: wayIn(join(mac.root, 'model.sock')),
    });
    assert.deepEqual(mac.inside(rules, data), ['end']);
  },
);

test('try.walls: no sandbox of ours takes in rules of macOS, as its names stay open whatever we refuse later', () => {
  const src = join(REPO, 'daemon', 'src');
  const takesIn = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
    (path) => path.endsWith('.ts') && /\(import \\?"/.test(readFileSync(join(src, path), 'utf8')),
  );
  assert.deepEqual(takesIn, []);
});

test('try.walls: what stands for Xinu Host gives no key, no permission and no sign-in', async () => {
  const { client, identity } = noHost({ version: '1.0.0', now: 1 });
  for (const [method, params] of [
    ['system.secret_get', { name: 'provider.fake' }],
    ['system.secret_get', { name: 'backup.key' }],
    ['system.secret_put', { name: 'daemon.identity', value: 'x' }],
  ] as const)
    await assert.rejects(client.call(method, params), { code: 'permission_missing' });
  assert.notEqual(identity.publicKey(), noHost({ version: '1.0.0', now: 1 }).identity.publicKey());
});

test('try.walls: only a try-out does without the word of Xinu Host', () => {
  const src = join(REPO, 'daemon', 'src');
  const says = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && readFileSync(join(src, path), 'utf8').includes('withoutHost'))
    .sort();
  assert.deepEqual(says, ['policy/host-view.ts', 'try/program.ts']);
});

test('try.walls: the parts that send or reach out are not in it, and a new part is out until somebody decides', () => {
  const dir = dataDir('/nowhere');
  const redactor = new PatternRedactor();
  const names = (entries: { module: { name: string } }[]): string[] => entries.map((e) => e.module.name);
  const inTry = names(
    tryModules({
      ...{ dir, redactor, door: '/nowhere/model.sock', shutdown: () => undefined, parts: () => [] },
      link: () => noHost({ version: '1.0.0', now: 1 }),
    }),
  );
  const all = names(shipped({ dir, redactor, importer: true }));
  assert.deepEqual(
    inTry.filter((name) => !all.includes(name)),
    [],
  );
  assert.deepEqual(
    all.filter((name) => !inTry.includes(name)).sort(),
    [
      // They reach a page, an account, a service, the house or the owner's devices.
      ...[
        'web',
        'browser',
        'connections',
        'more-connections',
        'cloud-files',
        'mcp',
        'mail',
        'lookups',
        'push',
      ],
      ...['nodes', 'lent', 'house', 'houseRules'],
      ...['sheet-links', 'pictures', 'find', 'outbound', 'calendar-contacts', 'credentials', 'errands'],
      ...['calls', 'call-stops'],
      // They read the mailboxes and the calendars, and a try-out has neither.
      'finders',
      ...['telegram', 'apple-messages', 'apple-notes', 'slack', 'github-notices', 'meetings', 'x'],
      // They read the owner's mail and pages at night, and ask for the next way to reach an account.
      ...['wiki', 'ways'],
      // Whose app is open, and who has tried to get in or claims to be the owner, only the real daemon knows.
      ...['unlock', 'tries', 'protection'],
      // They read the code of a sign-in, give out what the owner keeps, and pay with it.
      ...['credentials_codes', 'vault_use', 'checkout'],
      // They start programs, or are brought by somebody else.
      ...['core-shell', 'documents', 'file-jobs', 'compose', 'mac', 'extensions'],
      ...['claude-plan', 'codex-plan', 'antigravity-plan', 'systems', 'desk-work'],
      // One looks for what runs in the tasks of the real daemon. The other goes on writing to people for the owner.
      ...['task-lookup', 'answering'],
      // They open files of the owner, hand some out, or ask somebody else.
      ...['importer', 'export', 'second-opinion', 'computers', 'transcripts'],
      // No number from Apple Health is in a copy.
      'health-days',
      // They are about the real installation. Whose computer it is, who pays there and how busy it is the real daemon knows:
      // a try-out is asked for through its gateway, thinks through its door, and is ended by it.
      ...['up', 'restore', 'backup', 'update', 'shipped', 'try', 'host', 'installation'],
    ].sort(),
    'say in try/modules.ts or here whether a try-out has this part',
  );
});
